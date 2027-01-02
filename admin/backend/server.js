import fs from 'fs';
import dayjs from 'dayjs';
import si from 'systeminformation';
import isPortReachable from 'is-port-reachable';
import * as writeFileAtomic from 'write-file-atomic';

// web related imports
import express from 'express';
import jwt from 'jsonwebtoken';
import cookieParser from 'cookie-parser';
import { rateLimit } from 'express-rate-limit';

// fetch nginx-webui modules
import logger from './modules/logger.js';
import certHandler from './modules/cert-handler.js';
import cryptoHandler from './modules/crypto-handler.js';
import loginHandler from './modules/login-handler.js';
import totpHandler from './modules/totp-handler.js';
import nginxHandler from './modules/nginx-handler.js';
import logrotateHandler from './modules/logrotate-handler.js';
import connectionHandler from './modules/connection-handler.js';
import notificationHandler from './modules/notification-handler.js';

// import version string
const version = (await import('../package.json', { with: { type: 'json' } })).default.version;

let previousDiskIOMs = 0;
let previousDiskIOTime = dayjs();

// keep the admin tool alive even if a single request or background task fails
process.on('unhandledRejection', e => {
    logger.error("Unhandled rejection: " + (e && e.stack || e));
});

process.once('SIGTERM', (code) => {
    process.exit(0);
});

class Server {
    constructor() {
        logger.info("Starting nginx-webui backend server... - Version: " + version);

        const isProd = process.env.NODE_ENV === 'production';

        this.devMode = !isProd;
        this.port = this.devMode ? 8080 : 3000;

        this.jwtSecret = process.env.JWT_SECRET;
        if (!this.jwtSecret) {
            this.jwtSecret = cryptoHandler.generateRandomHex(64);
            if (this.devMode) {
                this.jwtSecret = "test1234567890ab";
            }
            logger.info("no JWT_SECRET environment variable found.");
            logger.info("Generated JWT_SECRET = " + this.jwtSecret);
        }

        this.jwtExpiresIn = process.env.JWT_EXPIRES_IN || '1h';
        this.cookieTokenName = this.devMode ? 'nginxwebuitoken_dev' : 'nginxwebuitoken';
        this.limiter = rateLimit({
            windowMs: 1000,
            max: 20
        });

        this.renewingDomains = new Set();

        this.app = express();
        this.setupRoutes();
    }


    renewalCert() {
        const config = nginxHandler.loadConfig();
        const oneMonthBefore = dayjs().add(-1, 'month');

        try {
            config.cert.forEach(cert => {
                if (cert.domain == "localhost_nginx_webui") return;

                if (("" + cert.autoRenewal) != "true") return;

                const filename = certHandler.getFullChainPath(cert.domain);

                let lastTime = dayjs('1900-01-01', 'YYYY-MM-DD');

                try {
                    // HTTP challenge cannot issue wildcard, it would replace it with a single domain cert
                    if (filename && certHandler.isWildcardCertFile(filename)) return;

                    const statObject = fs.statSync(filename);
                    if (statObject && statObject.mtime) lastTime = dayjs(statObject.mtime);
                } catch (e) {
                    // not exist
                }

                if (lastTime.isAfter(oneMonthBefore))
                    return;

                if (this.renewingDomains.has(cert.domain)) return;

                this.runCertRenewal(cert.domain, () => certHandler.renewCertHTTP(cert.domain, cert.adminEmail));
            });
        } catch (e) {
            logger.error(e);
        }
    }

    // runs in background and reports the result as a notification. resolves to true on success
    async runCertRenewal(domain, renew) {
        this.renewingDomains.add(domain);

        try {
            await renew();
        } catch (e) {
            logger.error("renewal failed for domain " + domain + ": " + e);
            notificationHandler.add('error', `Certificate renewal failed: ${domain}`, e.message);
            return false;
        } finally {
            this.renewingDomains.delete(domain);
        }

        nginxHandler.reloadNginx(result => {
            if (result.error)
                notificationHandler.add('warning', `Certificate renewed, but nginx reload failed: ${domain}`, result.stderr);
            else
                notificationHandler.add('success', `Certificate renewed: ${domain}`, 'nginx was reloaded.');
        });
        return true;
    }

    notifyExpiringCerts() {
        try {
            certHandler.getExpiryList().forEach(({ domain, validTo }) => {
                const days = Math.floor((validTo - Date.now()) / (24 * 60 * 60 * 1000));
                const step = [0, 3, 7, 14].find(e => days < e);
                if (step === undefined) return;

                // once per step
                const key = `expiry|${domain}|${validTo.toISOString()}|${step}`;
                const date = validTo.toISOString().slice(0, 10);
                if (days < 0)
                    notificationHandler.add('error', `Certificate expired: ${domain}`, `Expired on ${date}.`, key);
                else
                    notificationHandler.add('warning', `Certificate expires soon: ${domain}`, `Expires on ${date} (${days} days left). Renew it in the cert menu.`, key);
            });
        } catch (e) {
            logger.error("Certificate expiry check error: " + e);
        }
    }

    setupRoutes() {
        const app = this.app;
        const devMode = this.devMode;
        const jwtSecret = this.jwtSecret;
        const jwtExpiresIn = this.jwtExpiresIn;
        const cookieTokenName = this.cookieTokenName;
        const limiter = this.limiter;

        app.set('trust proxy', process.env.TRUST_PROXY ? +(process.env.TRUST_PROXY) : 1);

        app.use((req, res, next) => {
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.setHeader('X-Frame-Options', 'SAMEORIGIN');
            res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
            res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self';");
            next();
        });

        app.use(cookieParser());
        app.use('/api', limiter);
        app.use(express.urlencoded({ extended: false, limit: '10mb' }));
        app.use('/static', express.static('../frontend'));

        app.use((req, res, next) => {
            if (req.path.startsWith('/static') || req.path.startsWith('/api/upstream/') || req.path === '/' || req.path === '/favicon.ico' || req.path === '/api/login' || req.path === '/api/checkLogin' || req.path === '/api/logout') {
                return next();
            }

            const token = req.cookies[cookieTokenName];

            if (!req || !token) {
                res.sendStatus(401);
                return;
            }

            try {
                const jwtInfo = jwt.verify(token, jwtSecret);
                if (!loginHandler.isTokenValid(jwtInfo)) throw new Error('token revoked');
                req.loginInfo = jwtInfo;
            }
            catch (e) {
                res.sendStatus(401);
                return;
            }

            next();
        });

        app.get('/', (req, res) => res.redirect('/static/login.html'));

        const setTokenCookie = (res, user) => {
            res.cookie(cookieTokenName, jwt.sign({ user }, jwtSecret, { expiresIn: jwtExpiresIn }), {
                httpOnly: true,
                secure: !devMode,
                sameSite: 'Strict'
            });
        };

        app.get('/api/getVersion', (req, res) => {
            res.send(version);
        });

        app.post('/api/login', (req, res) => {
            const { errorMessage, needCode } = loginHandler.login(req.body.user, req.body.password, req.body.code);

            if (errorMessage || needCode) {
                res.json({ success: false, errorMessage, needCode });
                return;
            }

            setTokenCookie(res, req.body.user);
            res.json({ success: true });
        });

        app.post('/api/checkLogin', (req, res) => {
            if (!req.loginInfo) {
                res.json({ success: false });
                return;
            }

            res.json({ success: true });
            return;
        });

        app.post('/api/logout', (req, res) => {
            res.clearCookie(cookieTokenName);
            res.json({ success: true });
        });

        // every user has the same permission, so anyone can manage the others
        const sendUserResult = (req, res, action, user, errorMessage) => {
            if (!errorMessage) logger.info(`${action}: ${user} (by ${req.loginInfo.user})`);
            res.json({ success: !errorMessage, errorMessage });
        };

        app.get('/api/getUsers', (req, res) => {
            res.json({ me: req.loginInfo.user, users: loginHandler.getUsers() });
        });

        app.post('/api/addUser', (req, res) => {
            const { user, password } = req.body;
            sendUserResult(req, res, 'added user', user, loginHandler.addUser(user, password));
        });

        app.post('/api/deleteUser', (req, res) => {
            const { user } = req.body;
            // also guarantees that at least one user remains
            const errorMessage = user === req.loginInfo.user ? 'you cannot delete yourself.' : loginHandler.deleteUser(user);
            sendUserResult(req, res, 'deleted user', user, errorMessage);
        });

        app.post('/api/changePassword', (req, res) => {
            const user = req.body.user || req.loginInfo.user;
            const errorMessage = loginHandler.changePassword(user, req.body.password);

            // changing the password logs out all sessions of the user: keep this one
            if (!errorMessage && user === req.loginInfo.user) setTokenCookie(res, user);
            sendUserResult(req, res, 'changed password', user, errorMessage);
        });

        app.post('/api/createTotpSecret', (req, res) => {
            const secret = totpHandler.generateSecret();
            res.json({ secret, uri: totpHandler.getUri(secret, `${req.loginInfo.user}@${req.hostname}`) });
        });

        app.post('/api/enableTotp', (req, res) => {
            const { user } = req.loginInfo;
            sendUserResult(req, res, 'enabled two-factor authentication', user, loginHandler.enableTotp(user, req.body.secret, req.body.code));
        });

        app.post('/api/disableTotp', (req, res) => {
            const { user } = req.body;
            sendUserResult(req, res, 'disabled two-factor authentication', user, loginHandler.disableTotp(user));
        });

        app.get('/api/getNginxStatus', (req, res, next) => {
            fetch('http://127.0.0.1:5000/status')
                .then(apiRes => apiRes.text())
                .then(resData => {
                    res.setHeader('Content-Type', 'text/html; charset=utf-8');
                    res.status(200).send(resData);
                })
                .catch(next);
        });

        app.get('/api/getAnubisStatus', (req, res, next) => {
            fetch('http://127.0.0.1:9090/metrics')
                .then(apiRes => apiRes.text())
                .then(resData => {
                    res.setHeader('Content-Type', 'text/html; charset=utf-8');
                    res.status(200).send(resData);
                })
                .catch(next);
        });

        app.get('/api/getCertList', (req, res) => {
            res.json(certHandler.getCertList());
        });

        app.post('/api/uploadCert', (req, res) => {
            certHandler.uploadCert(req.body.domain, req.body.cert, req.body.key);
            res.json({ success: true });
        });

        app.post('/api/deleteCert', (req, res) => {
            certHandler.deleteCert(req.body.domain);
            res.json({ success: true });
        });

        // returns immediately. the result is sent as a notification
        app.post('/api/renewCertHTTP', (req, res) => {
            const { domain, email } = req.body;
            if (this.renewingDomains.has(domain)) {
                res.json({ success: false, message: 'renewal is already in progress' });
                return;
            }

            this.runCertRenewal(domain, () => certHandler.renewCertHTTP(domain, email));
            res.json({ success: true });
        });

        // returns TXT values to set. the result is sent as a notification
        app.post('/api/renewCertDNS', (req, res) => {
            const { domain, email } = req.body;
            const wildcard = req.body.wildcard == 'true';
            if (this.renewingDomains.has(domain)) {
                res.json({ success: false, message: 'renewal is already in progress' });
                return;
            }

            this.runCertRenewal(domain, () => certHandler.renewCertDNS(domain, email, wildcard, (txtValues) => { res.json(txtValues); }))
                .then(success => {
                    // finished without TXT challenge
                    if (!res.writableEnded) res.json({ success });
                });
        });

        app.get('/api/getNotifications', (req, res) => {
            res.json({ list: notificationHandler.list, renewingDomains: [...this.renewingDomains] });
        });

        app.post('/api/markNotificationsRead', (req, res) => {
            notificationHandler.markRead(+req.body.lastId);
            res.json({ success: true });
        });

        app.get('/api/getNetworkBytes', (req, res, next) => {
            si.networkStats()
                .then(data => { res.json({ rx: data[0].rx_sec, tx: data[0].tx_sec }); })
                .catch(next);
        });

        app.get('/api/getCurrentLoad', (req, res, next) => {
            Promise.all([si.currentLoad(), si.mem(), si.disksIO()])
                .then(([cpuData, memData, diskData]) => {
                    let usagePercent = 0;
                    const currentTime = dayjs();

                    if (previousDiskIOMs != 0) {
                        const deltaBusyMs = diskData.ms - previousDiskIOMs;
                        const deltaTimeMs = currentTime.diff(previousDiskIOTime, 'millisecond');
                        usagePercent = (deltaBusyMs / deltaTimeMs) * 100;
                        usagePercent = Math.min(Math.max(usagePercent, 0), 100);
                    }

                    previousDiskIOMs = diskData.ms;
                    previousDiskIOTime = currentTime;

                    res.json({ cpuLoad: cpuData.currentLoad, memLoad: (memData.total - memData.available) / memData.total * 100, diskLoad: usagePercent });
                })
                .catch(next);
        });

        app.get('/api/getNginxAccessLog', (req, res) => {
            nginxHandler.getNginxAccessLog(1000).then((lines) => res.send(lines)).catch(err => res.status(500).send('ERROR'));
        });

        app.get('/api/getNginxErrorLog', (req, res) => {
            nginxHandler.getNginxErrorLog(1000).then((lines) => res.send(lines)).catch(err => res.status(500).send('ERROR'));
        });

        app.get('/api/getLogrotate', (req, res) => {
            const content = logrotateHandler.getLogrotate();
            res.send(content);
        });

        app.post('/api/saveLogrotate', (req, res) => {
            logrotateHandler.saveLogrotate(req.body.logrotate);
            res.json({ success: true });
        });

        app.get('/api/getAnubisConfig', (req, res) => {
            res.send(fs.readFileSync("/data/anubis.yaml").toString());
        });

        app.post('/api/saveAnubisConfig', (req, res) => {
            writeFileAtomic.sync("/data/anubis.yaml", req.body.anubisConfig);
            res.json({ success: true });
        });

        app.get('/api/getConfig', (req, res) => {
            res.setHeader('X-Config-Version', nginxHandler.getConfigVersion());
            res.json(nginxHandler.loadConfig());
        });

        app.post('/api/saveConfig', (req, res) => {
            if (!req.body.config) { res.sendStatus(500); return; }

            const invalidNames = nginxHandler.findInvalidUpstreamNames(JSON.parse(req.body.config));
            if (invalidNames.length > 0) {
                res.json({ success: false, message: "Invalid server group name (allowed: A-Z a-z 0-9 _ . -, max 64 characters): " + invalidNames.join(", ") });
                return;
            }

            const invalidBlockedIps = nginxHandler.findInvalidBlockedIps(JSON.parse(req.body.config));
            if (invalidBlockedIps.length > 0) {
                res.json({ success: false, message: "Invalid blocked IP (allowed: IPv4/IPv6 address or CIDR, except /0): " + invalidBlockedIps.map(e => e || '(empty)').join(", ") });
                return;
            }

            // the upstream API or another browser may have changed the config after this page was loaded
            if (req.body.force != 'true' && req.body.version !== nginxHandler.getConfigVersion()) {
                res.json({ success: false, conflict: true, message: "config was changed elsewhere" });
                return;
            }

            nginxHandler.saveConfig(req.body.config);
            res.json({ success: true, version: nginxHandler.getConfigVersion() });
        });

        app.post('/api/previewConfig', (req, res) => {
            const preview = nginxHandler.generateNginxConfigFromRequest(JSON.parse(req.body.config));
            const current = nginxHandler.getCurrentConfig();
            const backup = nginxHandler.getBackupConfig();

            res.json({ preview, current, backup });
        });

        app.post('/api/testConfig', (req, res) => {
            nginxHandler.testConfig(req.body && req.body.config, (obj) => {
                res.json(obj);
            });
        });

        app.post('/api/applyConfig', (req, res) => {
            nginxHandler.applyConfig(obj => res.json(obj));
        });

        app.post('/api/checkServerStatus', (req, res) => {
            let backend;
            try {
                backend = connectionHandler.parseAddress(req.body.address);
            } catch (e) {
                res.json({ success: false, message: e.message });
                return;
            }

            isPortReachable(backend.port, { host: backend.host })
                .then(reachable => {
                    if (reachable) res.json({ success: true, message: "connected" });
                    else res.json({ success: false, message: "failed" });
                })
                .catch(err => res.json({ success: false, message: err.message }));
        });

        app.get('/api/getConnectionSummary', (req, res) => {
            connectionHandler.getSummary(nginxHandler.loadConfig().upstream)
                .then(summary => res.json(summary))
                .catch(e => {
                    logger.error("Connection summary error: " + e);
                    res.status(500).json({ error: "failed to read connections" });
                });
        });

        // returns only the number. must be registered before the ':enable_type' route
        app.get('/api/upstream/:upstream_name/:backend_address/connections', (req, res) => {
            const { upstream_name, backend_address } = req.params;

            try {
                this.findAuthorizedBackend(nginxHandler.loadConfig(), upstream_name, backend_address, this.getBearerToken(req));
            } catch (e) {
                logger.error("Upstream connections route error: " + e);
                res.status(400).json({ error: "No such upstream or backend address" });
                return;
            }

            connectionHandler.getBackendConnections(backend_address)
                .then(count => res.json(count))
                .catch(e => {
                    logger.error("Upstream connections route error: " + e);
                    res.status(500).json({ error: "failed to count connections" });
                });
        });

        app.get('/api/upstream/:upstream_name/:backend_address/:enable_type', (req, res) => {
            if (!['enable', 'drain', 'disable'].includes(req.params.enable_type)) {
                res.status(400).json({ error: "Unknown action (enable, drain, disable or connections)" });
                return;
            }

            try {
                const config = nginxHandler.loadConfig();
                const { upstream_name, backend_address } = req.params;
                const backend = this.findAuthorizedBackend(config, upstream_name, backend_address, this.getBearerToken(req));

                if (req.params.enable_type == "disable") {
                    backend.disable = true;
                    nginxHandler.saveConfig(JSON.stringify(config, null, '\t'));
                }
                if (req.params.enable_type == "enable") {
                    backend.disable = false;
                    backend.drain = false;
                    nginxHandler.saveConfig(JSON.stringify(config, null, '\t'));
                }
                if (req.params.enable_type == "drain") {
                    backend.disable = false;
                    backend.drain = true;
                    nginxHandler.saveConfig(JSON.stringify(config, null, '\t'));
                }

                // let 'curl -f' notice that the change is not applied
                nginxHandler.applyConfig(obj => {
                    const target = `${req.params.enable_type} ${upstream_name} / ${backend_address}`;
                    if (obj.error)
                        notificationHandler.add('error', `Upstream API failed: ${target}`, 'Saved but not applied. ' + obj.stderr);
                    else
                        notificationHandler.add('info', `Upstream API: ${target}`);

                    res.status(obj.error ? 500 : 200).json(obj);
                });
            } catch (e) {
                logger.error("Upstream route error: " + e);
                res.status(400).json({ error: "No such upstream or backend address" });
            }
        });

        app.use((err, req, res, next) => {
            logger.error(err);
            res.sendStatus(500);
        });
    }

    getBearerToken(req) {
        const authHeader = req.header("Authorization");
        return authHeader ? authHeader.split(" ")[1] : null;
    }

    // throws if the auth key is wrong or the backend does not exist
    findAuthorizedBackend(config, upstreamName, address, authKey) {
        const upstream = config.upstream.find(e => e.upstreamName == upstreamName);
        if (!upstream || !upstream.upstreamAuthKey || upstream.upstreamAuthKey !== authKey) {
            throw new Error('auth fail');
        }

        const backend = upstream.nodes.find(e => e.address == address);
        if (!backend) {
            throw new Error('no such backend');
        }

        return backend;
    }

    registerInterval(interval, task, runAtStart = true) {
        if (runAtStart)
            task();
        setInterval(() => {
            try {
                task();
            } catch (e) {
                logger.error("Error occured in scheduled task: ", e);
            }
        }, interval);
    }

    start() {
        this.app.listen(this.port, () => logger.info(`listening on port ${this.port}`));
        this.registerInterval(7 * 60 * 60 * 1000, () => { this.renewalCert(); }, false); // check cert renewal every 7 hours
        this.registerInterval(24 * 60 * 60 * 1000, () => {
            logrotateHandler.rotateLog(message => notificationHandler.add('error', 'Log rotation failed', message));
        }); // run daily
        this.registerInterval(24 * 60 * 60 * 1000, () => { this.notifyExpiringCerts(); }); // run daily
    }
}

// instantiate and start server
new Server().start();
