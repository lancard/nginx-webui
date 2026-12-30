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

    // throws if the backend IP is unknown, because unknown is not zero
    async resolveBackend(address) {
        const match = /^(?:\[([^\]]+)\]|([^:\/\s]+))(?::(\d+))?$/.exec(address);
        if (!match) throw new Error('unsupported address: ' + address);

        const ips = await dns.promises.lookup(match[1] || match[2], { all: true });
        return { ips: ips.map(e => e.address), port: match[3] || '80' };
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
        const all = await this.readConnections();
        const listenPorts = new Set(all.filter(e => e.state == 'LISTEN').map(e => e.localPort));
        const list = all
            .filter(e => e.state != 'LISTEN' && e.state != 'TIME_WAIT')
            .map(e => ({ ...e, direction: isLoopback(e.peerAddress) ? 'internal' : listenPorts.has(e.localPort) ? 'inbound' : 'outbound' }));

        const inbound = list.filter(e => e.direction == 'inbound');
        const total = this.countActive(inbound);
        const admin = this.countActive(inbound.filter(e => e.localPort == adminPort));

        const upstreamSummaries = await Promise.all((upstreams || []).map(async ({ upstreamName, nodes }) => {
            const nodeSummaries = await Promise.all(nodes.map(async ({ address }) => {
                try {
                    const backend = await this.resolveBackend(address);
                    const connected = list.filter(e => this.isConnectedTo(e, backend));
                    connected.forEach(e => { e.direction = e.direction.startsWith('upstream: ') ? `${e.direction}, ${upstreamName}` : `upstream: ${upstreamName}`; });
                    return { address, connections: this.countActive(connected) };
                } catch (e) {
                    return { address, connections: null, error: e.message };
                }
            }));

            return { name: upstreamName, connections: nodeSummaries.reduce((sum, e) => sum + (e.connections || 0), 0), nodes: nodeSummaries };
        }));

        return { inbound: { total, admin, service: total - admin }, upstreams: upstreamSummaries, list };
    }
}

const defaultHandler = new ConnectionHandler();
export default defaultHandler;
