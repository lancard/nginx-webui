import fs from 'fs';
import net from 'net';
import dns from 'dns';

// ESTABLISHED, SYN_SENT, CLOSE_WAIT (see include/net/tcp_states.h in linux kernel)
const activeTcpStates = ['01', '02', '08'];

class UpstreamStatusHandler {
    constructor(options = {}) {
        this.nginxConfigFile = options.nginxConfigFile || '/etc/nginx/nginx.conf';
        this.procFiles = options.procFiles || ['/proc/net/tcp', '/proc/net/tcp6'];
        this.lastBusyTime = new Map(); // last time a draining/disabled backend had a connection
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

    // '0100007F:1F90' -> '127.0.0.1:8080' (each 32bit word is little endian)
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

        return `${ip}|${parseInt(hexPort, 16)}`;
    }

    // connection count by peer 'ip|port'
    async readPeerCounts() {
        const counts = new Map();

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
                const peer = this.parseProcAddress(columns[2]);
                counts.set(peer, (counts.get(peer) || 0) + 1);
            });
        }

        return counts;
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

    // read from the applied nginx.conf, because saved config may not be applied yet
    getAppliedState(nginxConfig, upstreamName, address) {
        const escapedName = upstreamName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const block = new RegExp(`^\\s*upstream\\s+${escapedName}\\s*\\{([^}]*)\\}`, 'm').exec(nginxConfig);
        if (!block) return 'not_applied';

        for (const statement of block[1].split(';')) {
            const tokens = statement.trim().split(/\s+/);
            if (tokens[0] != 'server' || tokens[1] != address) continue;
            if (tokens.includes('down')) return 'disabled';
            if (tokens.includes('drain')) return 'draining';
            return 'active';
        }

        return 'not_applied';
    }

    async getNodeStatus(upstreamName, address, nginxConfig, peerCounts) {
        const key = `${upstreamName}|${address}`;
        const state = this.getAppliedState(nginxConfig, upstreamName, address);
        const status = { upstream: upstreamName, address, state, port: null, ips: [], connections: null, idleSeconds: null };
        const now = Date.now();

        try {
            const { host, port } = this.parseAddress(address);
            status.port = port;
            status.ips = [...new Set(await this.resolveHost(host, nginxConfig))];
            status.connections = status.ips.reduce((sum, ip) => sum + (peerCounts.get(`${ip}|${port}`) || 0), 0);
        } catch (e) {
            // unknown is not zero: never report a backend as idle when it could not be checked
            status.error = e.message;
        }

        if (state != 'draining' && state != 'disabled') {
            this.lastBusyTime.delete(key);
            return status;
        }

        if (status.connections !== 0 || !this.lastBusyTime.has(key)) this.lastBusyTime.set(key, now);
        if (status.connections !== null) status.idleSeconds = Math.floor((now - this.lastBusyTime.get(key)) / 1000);

        return status;
    }

    async getStatus(upstreams) {
        const nginxConfig = await fs.promises.readFile(this.nginxConfigFile, 'utf8');
        const peerCounts = await this.readPeerCounts();

        return Promise.all((upstreams || []).flatMap(e =>
            e.nodes.map(ee => this.getNodeStatus(e.upstreamName, ee.address, nginxConfig, peerCounts))));
    }

    // keep idle time of draining/disabled backends up to date
    async sample(upstreams) {
        const nginxConfig = await fs.promises.readFile(this.nginxConfigFile, 'utf8');
        const targets = (upstreams || [])
            .map(e => ({
                upstreamName: e.upstreamName,
                nodes: e.nodes.filter(ee => {
                    const state = this.getAppliedState(nginxConfig, e.upstreamName, ee.address);
                    if (state == 'draining' || state == 'disabled') return true;
                    this.lastBusyTime.delete(`${e.upstreamName}|${ee.address}`);
                    return false;
                })
            }))
            .filter(e => e.nodes.length > 0);

        if (targets.length > 0) await this.getStatus(targets);
    }
}

export { UpstreamStatusHandler };

const defaultHandler = new UpstreamStatusHandler();
export default defaultHandler;
