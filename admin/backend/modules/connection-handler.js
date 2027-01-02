import dns from 'dns';
import si from 'systeminformation';

const activeStates = ['ESTABLISHED', 'SYN_SENT', 'CLOSE_WAIT'];
const adminPort = 81; // admin tool port in default_nginx.conf

const isLoopback = ip => ip.startsWith('127.') || ip == '::1';

class ConnectionHandler {
    async readConnections() {
        const list = (await si.networkConnections())
            .filter(e => e.protocol.startsWith('tcp'))
            .map(e => ({ ...e, peerAddress: e.peerAddress.replace(/^::ffff:/i, '') }));

        // systeminformation returns an empty list on failure, but nginx-webui itself always listens
        if (!list.some(e => e.state == 'LISTEN')) throw new Error('failed to read connections');

        return list;
    }

    // host, host:port, [ipv6] or [ipv6]:port (nginx uses port 80 if omitted)
    parseAddress(address) {
        const match = /^(?:\[([^\]]+)\]|([^:\/\s]+))(?::(\d+))?$/.exec(address);
        if (!match) throw new Error('unsupported address: ' + address);

        return { host: match[1] || match[2], port: match[3] || '80' };
    }

    // throws if the backend IP is unknown, because unknown is not zero
    async resolveBackend(address) {
        const { host, port } = this.parseAddress(address);
        const ips = await dns.promises.lookup(host, { all: true });
        return { ips: ips.map(e => e.address), port };
    }

    isConnectedTo(connection, { ips, port }) {
        // netstat may cut long IPv6 addresses, so compare only the visible part
        return connection.peerPort == port && ips.some(ip =>
            ip.includes(':') ? connection.peerAddress.includes(':') && ip.startsWith(connection.peerAddress) : ip == connection.peerAddress);
    }

    countActive(connections) {
        return connections.filter(e => activeStates.includes(e.state)).length;
    }

    async getBackendConnections(address) {
        const [list, backend] = await Promise.all([this.readConnections(), this.resolveBackend(address)]);
        return this.countActive(list.filter(e => this.isConnectedTo(e, backend)));
    }

    async getSummary(upstreams) {
        const list = await this.readConnections();
        const listenPorts = new Set(list.filter(e => e.state == 'LISTEN').map(e => e.localPort));
        const inbound = list.filter(e => listenPorts.has(e.localPort) && !isLoopback(e.peerAddress));
        const total = this.countActive(inbound);
        const admin = this.countActive(inbound.filter(e => e.localPort == adminPort));

        const upstreamSummaries = await Promise.all((upstreams || []).map(async ({ upstreamName, nodes }) => {
            const nodeSummaries = await Promise.all(nodes.map(async ({ address }) => {
                try {
                    const backend = await this.resolveBackend(address);
                    return { address, connections: this.countActive(list.filter(e => this.isConnectedTo(e, backend))) };
                } catch (e) {
                    return { address, connections: null, error: e.message };
                }
            }));

            const counts = nodeSummaries.map(e => e.connections).filter(e => e !== null);
            const connections = counts.length > 0 ? counts.reduce((sum, e) => sum + e, 0) : null;
            return { name: upstreamName, connections, nodes: nodeSummaries };
        }));

        return { inbound: { total, admin, service: total - admin }, upstreams: upstreamSummaries };
    }
}

const defaultHandler = new ConnectionHandler();
export default defaultHandler;
