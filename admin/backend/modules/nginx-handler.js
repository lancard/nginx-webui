import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import dayjs from 'dayjs';
import validator from 'validator';
import NginxBeautify from 'nginxbeautify';
import * as writeFileAtomic from 'write-file-atomic';
import { exec, execFile } from 'child_process';
import { read } from 'read-last-lines';

// used as nginx upstream name, cookie name prefix and API path segment
// (keep in sync with admin/frontend/index.js)
const upstreamNameRegex = /^[A-Za-z0-9_.-]{1,64}$/;

// keep in sync with admin/frontend/index.js
const logFiles = ['access.log', 'error.log', 'admin_access.log', 'admin_error.log'];

class NginxHandler {
    constructor(options = {}) {
        this.nginxBeautifier = new NginxBeautify();
        this.configFile = options.configFile || '/data/config.json';
    }

    loadConfig() {
        try {
            return JSON.parse(fs.readFileSync(this.configFile));
        }
        catch (e) {
            return {};
        }
    }

    // changes whenever the saved config changes, to detect stale saves
    getConfigVersion() {
        if (!fs.existsSync(this.configFile)) return 'none';
        return crypto.createHash('sha256').update(fs.readFileSync(this.configFile)).digest('hex');
    }

    saveConfig(configText) {
        writeFileAtomic.sync(this.configFile, configText);
    }

    findInvalidUpstreamNames(config) {
        return (config.upstream || [])
            .map(e => e.upstreamName)
            .filter(name => typeof name !== 'string' || !upstreamNameRegex.test(name));
    }

    // entries: { address: IP or CIDR, memo: free text (never written to nginx.conf) }
    getBlockedAddresses(config) {
        return [...new Set((config.blockedIps || []).map(e => String(e.address ?? '').trim()))];
    }

    // zone ids (%eth0) are not supported by nginx, and /0 would block everyone
    findInvalidBlockedIps(config) {
        return this.getBlockedAddresses(config)
            .filter(e => !(validator.isIP(e) || validator.isIPRange(e)) || e.includes('%') || e.endsWith('/0'));
    }

    // derived from the address so it survives reordering and backend IP changes
    getRouteId(address) {
        // expose the real address only when requested (nginx rejects route longer than 32)
        if (process.env.STICKY_ROUTE_PLAIN === 'true' && /^[A-Za-z0-9_.:-]{1,32}$/.test(address))
            return address;

        return crypto.createHash('sha256').update(address).digest('hex').slice(0, 16);
    }

    hasListen80(configText) {
        // listen 80, [::]:80, *:80 or 1.2.3.4:80
        const regex = /^\s*listen\s+(?:\S+:)?80(?:\s|;|$)/m;
        return regex.test(configText);
    }

    // 'anubis' or 'anubis_without_ipcheck' (see anubis.conf) if a location uses it.
    // null if the user already handles the path of the challenge page
    findAnubisName(site) {
        if (JSON.stringify(site).includes('within.website')) return null;

        const text = [site.siteConfig, ...site.locations.map(e => e.config)].join('\n');
        return /^\s*auth_request\s+\/\.(anubis(?:_without_ipcheck)?)\s*;/m.exec(text)?.[1] ?? null;
    }

    configToNginxConfig(config) {
        let nginxConfig = config.common + "\n";

        nginxConfig += `\n\n\n`;

        // geo + if instead of http-level deny: deny is not inherited by blocks having their own
        // allow/deny, and it would also block the admin tool
        const blockedAddresses = this.getBlockedAddresses(config);
        if (blockedAddresses.length > 0) {
            nginxConfig += `geo $blocked_ip {\n  default 0;\n`;
            blockedAddresses.forEach(e => { nginxConfig += `  ${e} 1;\n`; });
            nginxConfig += `}\n\n`;
        }

        // used by easy mode locations (admin/frontend/modules/easy-site.js)
        if (JSON.stringify(config.site).includes('$webui_connection_upgrade')) {
            nginxConfig += `map $http_upgrade $webui_connection_upgrade {\n  default upgrade;\n  '' '';\n}\n\n`;
        }

        config.upstream.forEach(e => {
            nginxConfig += `upstream ${e.upstreamName} {\n`;

            e.nodes.forEach(ee => {
                nginxConfig += `  zone dns_lookup_shared_table 64k;\n`;
                nginxConfig += `  server ${ee.address} ${ee.backup ? "backup" : ""} ${ee.disable ? "down" : ee.drain ? "drain" : ""} weight=${ee.weight} max_fails=${ee.maxFails} fail_timeout=${ee.failTimeout} ${e.stickyCookie ? "route=" + this.getRouteId(ee.address) : ""} resolve;\n`;
            });

            if (e.stickyCookie) {
                nginxConfig += `  sticky cookie ${e.upstreamName}_target_route_id path=/ httponly;\n`;
            }

            nginxConfig += `\n}\n`;
        });

        nginxConfig += `\n\n\n`;

        config.site.forEach(e => {
            nginxConfig += `# ${e.siteName}\n            server { \n                ${e.serverName && e.serverName != "" ? "server_name " + e.serverName + ";" : ""}\n                ${blockedAddresses.length > 0 ? "if ($blocked_ip) { return 403; }" : ""}\n                ${e.siteConfig}\n                \n            `;

            let isFoundAcmeChallenge = false;

            e.locations.forEach(ee => {
                // nginx treats '/path' and '^~ /path' as duplicates
                if (/^\s*(?:\^~\s*)?\/\.well-known\/acme-challenge\/?\s*$/.test(ee.address))
                    isFoundAcmeChallenge = true;

                nginxConfig += `  location ${ee.address} { \n ${ee.config} \n }\n`;
            });

            if (!isFoundAcmeChallenge && this.hasListen80(e.siteConfig)) {
                nginxConfig += `  location /.well-known/acme-challenge { \n root /usr/share/nginx/html; \n }\n`;
            }

            // the challenge page loads its files from this path, even if only '/api' is protected
            const anubisName = this.findAnubisName(e);
            if (anubisName) {
                nginxConfig += `  location /.within.website/ { \n error_page 401 = @${anubisName}; \n return 401; \n }\n`;
            }

            nginxConfig += `  include /etc/nginx/anubis.conf;\n`;

            nginxConfig += `\n}\n`;
        });

        return nginxConfig;
    }

    generateNginxConfig() {
        let nginxConfig = fs.readFileSync('/default_config/default_nginx.conf').toString();

        nginxConfig = nginxConfig.split("#[replaced_location]").join(this.configToNginxConfig(this.loadConfig()));

        return this.nginxBeautifier.parse(nginxConfig);
    }

    generateNginxConfigFromRequest(config) {
        let nginxConfig = fs.readFileSync('/default_config/default_nginx.conf').toString();

        nginxConfig = nginxConfig.split("#[replaced_location]").join(this.configToNginxConfig(config));

        return this.nginxBeautifier.parse(nginxConfig);
    }

    testConfig(configString, callback) {
        let nginxConfig;
        try {
            if (configString) {
                let configObj = null;
                try {
                    configObj = typeof configString === 'string' ? JSON.parse(configString) : configString;
                } catch (e) {
                    // if parse fails, treat as no-op and use current config
                    configObj = null;
                }

                if (configObj) nginxConfig = this.generateNginxConfigFromRequest(configObj);
                else nginxConfig = this.generateNginxConfig();
            } else {
                nginxConfig = this.generateNginxConfig();
            }

        } catch (e) {
            if (callback) return callback({ error: e, stdout: null, stderr: e.message });
            return;
        }

        this.checkNginxConfig(nginxConfig, obj => { if (callback) callback(obj); });
    }

    // same directory as the real file, because nginx resolves relative includes from there
    checkNginxConfig(nginxConfig, callback) {
        const testFile = `/etc/nginx/nginx-test-${crypto.randomUUID()}.conf`;
        writeFileAtomic.sync(testFile, nginxConfig);

        execFile("nginx", ["-t", "-c", testFile], (error, stdout, stderr) => {
            fs.rmSync(testFile, { force: true });
            callback({ error, stdout, stderr });
        });
    }

    applyConfig(callback) {
        const nginxConfig = this.generateNginxConfig();

        // never overwrite nginx.conf with a broken one, or nginx cannot start after a restart
        this.checkNginxConfig(nginxConfig, result => {
            if (result.error) {
                if (callback) callback(result);
                return;
            }

            writeFileAtomic.sync('/etc/nginx/nginx.conf', nginxConfig);
            writeFileAtomic.sync('/data/nginx.conf', nginxConfig);

            this.reloadNginx(callback);
        });
    }

    reloadNginx(callback) {
        exec("nginx -s reload", (error, stdout, stderr) => {
            const obj = {
                error,
                stdout,
                stderr
            };

            if (callback) {
                callback(obj);
            }
        });
    }

    async getNginxLog(file, lines = 1000) {
        if (!logFiles.includes(file)) throw new Error('unknown log file: ' + file);
        return read('/var/log/nginx/' + file, lines);
    }

    getCurrentConfig() {
        return fs.readFileSync('/etc/nginx/nginx.conf').toString();
    }

    getBackupConfig() {
        return fs.readFileSync('/data/nginx.conf').toString();
    }
}

const defaultHandler = new NginxHandler();
export default defaultHandler;
