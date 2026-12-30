import fs from 'fs';
import net from 'net';
import dns from 'dns';

// ESTABLISHED, SYN_SENT, CLOSE_WAIT (see include/net/tcp_states.h in linux kernel)
const activeTcpStates = ['01', '02', '08'];

// admin tool port in default_nginx.conf
const adminPort = 81;

class ConnectionHandler {
    constructor(options = {}) {
        this.nginxConfigFile = options.nginxConfigFile || '/etc/nginx/nginx.conf';
        this.procFiles = options.procFiles || ['/proc/net/tcp', '/proc/net/tcp6'];
    }

    parseAddress(address) {
        const match = /^(?:\[([^\]]+)\]|([^:\/\s]+))(?::(\d+))?$/.exec(address);
        if (!match) throw new Error('unsupported address: ' + address);
        return { host: match[1] || match[2], port: +(match[3] || 80) };
    }

    normalizeIp(ip) {
        if (!net.isIPv6(ip)) return ip;
        const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
        if (mapped) return mapped[1];
        return new URL(`http://[${ip}]`).hostname.slice(1, -1);
    }

    // '0100007F:1F90' -> { ip: '127.0.0.1', port: 8080 } (each 32bit word is little endian)
    parseProcAddress(text) {
        const [hexIp, hexPort] = text.split(':');
        const bytes = [];
        for (let a = 0; a < hexIp.length; a += 8) {
            for (let b = 6; b >= 0; b -= 2) bytes.push(parseInt(hexIp.substr(a + b, 2), 16));
        }

        let ip;
        if (bytes.length == 4) {
            ip = bytes.join('.');
        } else if (bytes.slice(0, 10).every(e => e == 0) && bytes[10] == 255 && bytes[11] == 255) {
            ip = bytes.slice(12).join('.');
        } else {
            const groups = [];
            for (let a = 0; a < 16; a += 2) groups.push((bytes[a] * 256 + bytes[a + 1]).toString(16));
            ip = this.normalizeIp(groups.join(':'));
        }

        return { ip, port: parseInt(hexPort, 16) };
    }

    async readConnections() {
        const connections = [];

        for (const file of this.procFiles) {
            let text;
            try {
                text = await fs.promises.readFile(file, 'utf8');
            } catch (e) {
                // no /proc/net/tcp6 if ipv6 is disabled
                if (e.code == 'ENOENT' && file.endsWith('6')) continue;
                throw e;
            }

            text.split('\n').slice(1).forEach(line => {
                const columns = line.trim().split(/\s+/);
                if (columns.length < 4 || !activeTcpStates.includes(columns[3])) return;
                connections.push({ local: this.parseProcAddress(columns[1]), peer: this.parseProcAddress(columns[2]) });
            });
        }

        return connections;
    }

    // use the same resolver as nginx, to look at the same backend IPs
    async resolveHost(host, nginxConfig) {
        if (net.isIP(host)) return [this.normalizeIp(host)];

        const match = /^\s*resolver\s+([^;]+);/m.exec(nginxConfig);
        const servers = match ? match[1].trim().split(/\s+/).filter(e => net.isIP(e.replace(/^\[([^\]]+)\](:\d+)?$/, '$1').replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, '$1'))) : [];

        if (servers.length == 0) {
            const list = await dns.promises.lookup(host, { all: true });
            return list.map(e => this.normalizeIp(e.address));
        }

        const resolver = new dns.promises.Resolver({ timeout: 2000, tries: 2 });
        resolver.setServers(servers);
        const results = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
        const ips = results.filter(e => e.status == 'fulfilled').flatMap(e => e.value);
        if (ips.length == 0) throw results[0].reason;
        return ips.map(e => this.normalizeIp(e));
    }

    getListenPorts(nginxConfig) {
        const ports = new Set();
        for (const [, address] of nginxConfig.matchAll(/^\s*listen\s+([^\s;]+)/gm)) {
            if (address.startsWith('unix:')) continue;
            const match = /(?:^|:)(\d+)$/.exec(address);
            ports.add(match ? +match[1] : 80);
        }
        return [...ports];
    }

    // throws if the backend IP is unknown, because unknown is not zero
    async countBackend(address, nginxConfig, connections) {
        const { host, port } = this.parseAddress(address);
        const ips = [...new Set(await this.resolveHost(host, nginxConfig))];
        const count = connections.filter(e => e.peer.port == port && ips.includes(e.peer.ip)).length;
        return { port, ips, connections: count };
    }

    async getBackendConnections(address) {
        const nginxConfig = await fs.promises.readFile(this.nginxConfigFile, 'utf8');
        return (await this.countBackend(address, nginxConfig, await this.readConnections())).connections;
    }

    async getSummary(upstreams) {
        const nginxConfig = await fs.promises.readFile(this.nginxConfigFile, 'utf8');
        const connections = await this.readConnections();
        const listenPorts = this.getListenPorts(nginxConfig);
        const isLoopback = ip => ip.startsWith('127.') || ip == '::1';
        const inbound = connections.filter(e => listenPorts.includes(e.local.port) && !isLoopback(e.peer.ip));
        const admin = inbound.filter(e => e.local.port == adminPort).length;

        return {
            listenPorts,
            inbound: { total: inbound.length, admin, service: inbound.length - admin },
            upstreams: await Promise.all((upstreams || []).map(async e => {
                const nodes = await Promise.all(e.nodes.map(ee =>
                    this.countBackend(ee.address, nginxConfig, connections)
                        .catch(error => ({ port: null, ips: [], connections: null, error: error.message }))
                        .then(result => ({ address: ee.address, ...result }))));

                return { name: e.upstreamName, connections: nodes.reduce((sum, ee) => sum + (ee.connections || 0), 0), nodes };
            }))
        };
    }
}

export { ConnectionHandler };

const defaultHandler = new ConnectionHandler();
export default defaultHandler;
