import dayjs from 'dayjs';
import Alpine, { version } from 'alpinejs';
import sort from '@alpinejs/sort'
import { themeChange } from 'theme-change'
import { renderSVG } from 'uqr';
import { ChartHandler } from './modules/chart-handler.js';
import { createEasySite, createRoute, findCertDomain, generateEasySite, isRedirect, validateEasySite } from './modules/easy-site.js';

const chartInstanceMap = {};

const chartGroups = [
    {
        title: 'System',
        charts: [
            { id: 'cpuLoad', title: 'CPU', unit: '%', digits: 1, max: 100 },
            { id: 'memLoad', title: 'Memory', unit: '%', digits: 1, max: 100 },
            { id: 'diskLoad', title: 'Disk', unit: '%', digits: 1, max: 100 },
        ]
    },
    {
        title: 'Network traffic',
        charts: [
            { id: 'receivedMbps', title: 'Received', unit: 'Mbps', digits: 2 },
            { id: 'sentMbps', title: 'Sent', unit: 'Mbps', digits: 2 },
        ]
    },
    {
        title: 'Nginx connections by state',
        charts: [
            { id: 'readingConnections', title: 'Reading', unit: '', digits: 0, integer: true },
            { id: 'writingConnections', title: 'Writing', unit: '', digits: 0, integer: true },
            { id: 'waitingConnections', title: 'Waiting', unit: '', digits: 0, integer: true },
        ]
    }
];

const emptyConnectionSummary = () => ({ inbound: { total: null, admin: null, service: null }, upstreams: [] });

const defaultServerProtection = `
# Enable the zones in HTTP Directive first.
# limit_req zone=req_per_ip burst=100 nodelay;
# limit_conn conn_per_ip 100;

# block by User-Agent
# if ($http_user_agent ~* "(sqlmap|nikto|masscan)") { return 403; }
`;

const defaultServerLocation = `# To enable Anubis, please remove the commented lines below.
# auth_request            /.anubis;
# error_page              401 = @anubis;

set $backend            http://test_backend_server_group;
proxy_pass              $backend;

proxy_set_header        Host $host:$server_port;
proxy_set_header        X-Real-IP $remote_addr;
proxy_set_header        X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header        X-Forwarded-Proto $scheme;

# Required for new HTTP-based CLI
proxy_http_version 1.1;
proxy_request_buffering off;
proxy_buffering off; # Required for HTTP-based CLI to work over SSL

# timeout
proxy_connect_timeout 5s;
proxy_send_timeout 900s;
proxy_read_timeout 900s;
send_timeout 900s;

# serve static file
# root /usr/share/nginx/html;

# cache (need 'proxy_buffering on' if you want to use)
# proxy_cache nginxcache;
# proxy_ignore_headers Cache-Control Expires Set-Cookie;
# proxy_cache_revalidate on;
# proxy_cache_lock on;
# proxy_cache_valid 200 301 302 1m; # 1min
# proxy_cache_use_stale error timeout http_500 http_502 http_503 http_504;
# proxy_cache_background_update on;
# add_header X-CACHE-STATUS $upstream_cache_status;
`;

const sampleCert = `-----BEGIN CERTIFICATE-----
ABCDEFGSAMPLE...
-----END CERTIFICATE-----
-----BEGIN CERTIFICATE-----
ABCDEFGSAMPLE...
-----END CERTIFICATE-----`;

const sampleKey = `-----BEGIN PRIVATE KEY-----
ABCDEFGSAMPLE...
-----END PRIVATE KEY-----`;


class FrontendApp {
    constructor() {
        themeChange();

        this.uiComponent = {};

        // for login page
        const savedUser = localStorage.getItem('savedUser') || '';
        this.uiComponent.login = {
            user: savedUser,
            saveUser: !!savedUser,
            password: '',
            code: '',
            needCode: false,
            showPassword: false
        }

        // for main data
        this.main = {
            logrotate: '',
            anubisConfig: '',
            nginx: {
                common: '',
                blockedIps: [],
                cert: [],
                upstream: [],
                site: []
            },
        };

        // for main ui component
        this.uiComponent.main = {
            theme: '',
            version: '',
            selectedMenu: 'dashboard',
            changePassword: {
                password: '',
                passwordConfirm: ''
            },
            me: '',
            users: [],
            userForm: { isNew: false, user: '', password: '', passwordConfirm: '' },
            totpForm: { secret: '', qr: '', code: '' },
            showNginxButtonGroup: false,
            connectionSummary: emptyConnectionSummary(),
            // keep in sync with admin/backend/modules/nginx-handler.js
            nginxLogs: [
                { file: 'access.log', title: 'Sites' },
                { file: 'error.log', title: 'Sites' },
                { file: 'admin_access.log', title: 'Admin tool (port 81)' },
                { file: 'admin_error.log', title: 'Admin tool (port 81)' }
            ].map(e => ({ ...e, text: '(click refresh button to display)' })),
            notifications: [],
            toasts: [],
            renewingDomains: [],
            chartGroups,
            chartValues: {},
            nginxPreview: {
                current: '',
                preview: ''
            },
            backendServerStatus: {},
            nginxStatus: {},
            certUpload: {
                domain: 'test.com',
                cert: sampleCert,
                key: sampleKey
            }
        }

    }

    handleAjaxError(jqxhr, textStatus, errorThrown) {
        console.dir("error : ", jqxhr, textStatus, errorThrown);
        if (jqxhr.status == 401) {
            alert('session ended. move to login page');
            location.href = 'login.html';
        }
    }


    parseJson(res) {
        if (res.status == 401) {
            alert('session ended. move to login page');
            location.href = 'login.html';
        }
        if (!res.ok) throw new Error(`request failed (HTTP ${res.status})`);
        return res.json();
    }

    showError(error) {
        alert("error : " + error.toString());
    }

    login() {
        fetch('/api/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ user: this.uiComponent.login.user, password: this.uiComponent.login.password, code: this.uiComponent.login.code })
        })
            .then(res => res.json())
            .then(ret => {
                if (ret.success) {
                    const { user, saveUser } = this.uiComponent.login;
                    if (saveUser) localStorage.setItem('savedUser', user);
                    else localStorage.removeItem('savedUser');

                    // keep the login page out of the browser history
                    location.replace('./index.html');
                    return;
                }

                this.uiComponent.login.code = '';
                this.uiComponent.login.needCode = !!ret.needCode;
                if (ret.needCode) setTimeout(() => login_code.focus(), 50); // after x-show made it visible
                if (ret.errorMessage) alert(ret.errorMessage);
            })
            .catch(this.showError);
    }

    logout() {
        fetch('/api/logout', { method: 'POST' })
            .then(() => { location.href = 'login.html'; })
            .catch(this.showError);
    }

    changePassword() {
        if (this.uiComponent.main.changePassword.password != this.uiComponent.main.changePassword.passwordConfirm) {
            alert('password different.');
            return;
        }

        this.postUserAction('changePassword', { password: this.uiComponent.main.changePassword.password })
            .then(success => {
                if (!success) return;

                password_modal.close();
                this.uiComponent.main.changePassword.password = '';
                this.uiComponent.main.changePassword.passwordConfirm = '';
                alert('changed.');
            });
    }

    // users
    loadUsers() {
        return fetch('/api/getUsers')
            .then(this.parseJson)
            .then(ret => {
                this.uiComponent.main.me = ret.me;
                this.uiComponent.main.users = ret.users;
            })
            .catch(err => console.error(err));
    }

    // resolves to true on success
    postUserAction(name, params) {
        return fetch('/api/' + name, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams(params)
        })
            .then(this.parseJson)
            .then(ret => {
                if (!ret.success) alert(ret.errorMessage);
                this.loadUsers();
                return ret.success;
            })
            .catch(this.showError);
    }

    // user: empty to add a new user, otherwise reset the password
    openUserForm(user = '') {
        this.uiComponent.main.userForm = { isNew: !user, user, password: '', passwordConfirm: '' };
        user_modal.showModal();
    }

    saveUserForm() {
        const { isNew, user, password, passwordConfirm } = this.uiComponent.main.userForm;
        if (password != passwordConfirm) {
            alert('password different.');
            return;
        }

        this.postUserAction(isNew ? 'addUser' : 'changePassword', { user, password })
            .then(success => { if (success) user_modal.close(); });
    }

    deleteUser(user) {
        if (confirm(`delete user '${user}'?`)) this.postUserAction('deleteUser', { user });
    }

    openTotpForm() {
        fetch('/api/createTotpSecret', { method: 'POST' })
            .then(this.parseJson)
            .then(ret => {
                const qr = 'data:image/svg+xml,' + encodeURIComponent(renderSVG(ret.uri, { border: 3 }));
                this.uiComponent.main.totpForm = { secret: ret.secret, qr, code: '' };
                totp_modal.showModal();
            })
            .catch(this.showError);
    }

    enableTotp() {
        const { secret, code } = this.uiComponent.main.totpForm;
        this.postUserAction('enableTotp', { secret, code })
            .then(success => { if (success) totp_modal.close(); });
    }

    disableTotp(user) {
        if (confirm(`disable two-factor authentication of '${user}'?`)) this.postUserAction('disableTotp', { user });
    }

    addCertRecordFromUI() {
        var domain = prompt('enter domain name', 'test.com');
        if (!domain || domain == '') {
            alert('aborted');
            return;
        }

        if (domain.indexOf("*") >= 0) {
            alert("not allow *.domain (use wildcard button)");
            return;
        }

        var adminEmail = prompt('enter admin email', 'admin@test.com');
        if (!adminEmail || adminEmail == '') {
            alert('aborted');
            return;
        }

        this.main.nginx.cert.push({ domain: domain, adminEmail: adminEmail, autoRenewal: "false" });
    }


    generateRandomString(length) {
        const byteLength = Math.ceil(length / 2);
        const array = new Uint8Array(byteLength);
        crypto.getRandomValues(array);

        const hex = [...array]
            .map(b => b.toString(16).padStart(2, '0'))
            .join('')
            .slice(0, length);

        return hex;
    }

    generateKey(upstream) {
        upstream.upstreamAuthKey = this.generateRandomString(32);
    }

    copyKey(upstream) {
        navigator.clipboard.writeText(upstream.upstreamAuthKey).then(() => { alert('copied!'); });
    }

    confirmKey(elem) {
        alert('click green save button to save changes.');
        // find dialog parents
        elem.closest('dialog').close();
    }

    openKeyDialog(elem) {
        elem.nextElementSibling.showModal();
    }

    isValidUpstreamName(name) {
        // keep in sync with admin/backend/modules/nginx-handler.js
        if (/^[A-Za-z0-9_.-]{1,64}$/.test(name))
            return true;

        alert("invalid server group name.\nallowed: A-Z a-z 0-9 _ . - (max 64 characters)");
        return false;
    }

    addUpstreamService() {
        var serviceName = prompt('enter backend server group(service) name', 'test_service');
        if (!serviceName || serviceName == '') {
            alert('aborted');
            return;
        }

        if (!this.isValidUpstreamName(serviceName))
            return;

        this.main.nginx.upstream.push({ upstreamName: serviceName, upstreamAuthKey: '', stickyCookie: false, nodes: [] });
    }

    deleteUpstreamService(upstream) {
        if (!confirm('delete?'))
            return;

        this.main.nginx.upstream = this.main.nginx.upstream.filter(e => e != upstream);
    }

    renameUpstreamService(upstream) {
        var serviceName = prompt('enter new backend server group(service) name', 'test_service');
        if (!serviceName || serviceName == '') {
            alert('aborted');
            return;
        }

        if (!this.isValidUpstreamName(serviceName))
            return;

        // easy mode sites follow the new name
        this.main.nginx.site.flatMap(e => e.easy?.routes || []).forEach(route => {
            if (route.upstream == upstream.upstreamName) route.upstream = serviceName;
        });

        upstream.upstreamName = serviceName;
    }

    checkBackendServerStatus(backendServer) {
        this.uiComponent.main.backendServerStatus[backendServer] = 'CHECKING';

        fetch('/api/checkServerStatus', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ address: backendServer })
        })
            .then(res => res.json())
            .then(ret => {
                if (ret && ret.success) {
                    this.uiComponent.main.backendServerStatus[backendServer] = 'SUCCESS';
                }
                else {
                    this.uiComponent.main.backendServerStatus[backendServer] = 'FAILED';
                }
            })
            .catch(err => console.error(err));
    }

    addBackendServer(upstream) {
        var backendServer = prompt('enter backend server address:port', '127.0.0.1:8080');
        if (!backendServer || backendServer == '') {
            alert('aborted');
            return;
        }
        upstream.nodes.push({ address: backendServer, weight: 1, maxFails: 3, failTimeout: 30, backup: false, drain: false, disable: false });
    }

    deleteBackendServer(upstream, backendServer) {
        if (!confirm('delete?'))
            return;

        upstream.nodes = upstream.nodes.filter(e => e != backendServer);
    }

    // blocked ips
    addBlockedIp() {
        this.main.nginx.blockedIps.push({ address: '', memo: '' });
    }

    deleteBlockedIp(item) {
        this.main.nginx.blockedIps = this.main.nginx.blockedIps.filter(e => e != item);
    }

    // sites
    addSite() {
        const domain = prompt('enter domain name', 'test.com')?.trim();
        if (!domain) {
            alert('aborted');
            return;
        }

        this.main.nginx.site.push({
            siteName: domain,
            serverName: domain,
            siteConfig: '',
            locations: [],
            easy: createEasySite(domain, this.main.nginx.upstream, this.getIssuedCerts())
        });
    }

    getIssuedCerts() {
        return this.main.nginx.cert.filter(e => e.modified);
    }

    switchToEasy(site) {
        if (!confirm("Switch to easy mode?\n\nAll directives and locations written in '" + site.siteName + "' will be LOST, and you need to fill in the form again.\n(Before saving, you can get them back by reloading the page.)"))
            return;

        site.easy = createEasySite(site.serverName, this.main.nginx.upstream, this.getIssuedCerts());
    }

    switchToAdvanced(site) {
        if (!confirm('Switch to advanced mode?\n\nThe generated config is kept, and you can edit it directly.\nGoing back to easy mode later will discard your edits.'))
            return;

        const generated = generateEasySite(site);
        site.siteConfig = generated.siteConfig + defaultServerProtection;
        site.locations = generated.locations;
        delete site.easy;
    }

    onChangeEasyHttps(site) {
        if (site.easy.https && !site.easy.certDomain)
            site.easy.certDomain = findCertDomain(site.serverName, this.getIssuedCerts());
    }

    isRedirect(action) {
        return isRedirect(action);
    }

    addRoute(site) {
        site.easy.routes.push(createRoute('/api', this.main.nginx.upstream));
    }

    deleteRoute(site, route) {
        site.easy.routes = site.easy.routes.filter(e => e != route);
    }

    getEasyErrors(site) {
        return validateEasySite(site, this.main.nginx.upstream, this.getIssuedCerts());
    }

    getEasyText(site) {
        const { siteConfig, locations } = generateEasySite(site);
        return siteConfig + locations.map(e => `\nlocation ${e.address} {\n${e.config.replace(/^(?=.)/gm, '    ')}}\n`).join('');
    }

    // returns false if a form has an error
    generateEasySites() {
        const sites = this.main.nginx.site.filter(e => e.easy);
        const errors = sites.flatMap(site => this.getEasyErrors(site).map(e => `[${site.siteName}] ${e}`));
        if (errors.length > 0) {
            alert('Domain/URL Handlers\n\n' + errors.join('\n'));
            return false;
        }

        sites.forEach(site => Object.assign(site, generateEasySite(site)));
        return true;
    }

    renameSite(site) {
        var siteName = prompt('enter new domain handler name', 'test_site_http');
        if (!siteName || siteName == '') {
            alert('aborted');
            return;
        }

        site.siteName = siteName;
    }

    deleteSite(site) {
        if (!confirm('delete?'))
            return;

        this.main.nginx.site = this.main.nginx.site.filter(e => e != site);
    }

    addLocation(site) {
        var locationDirective = prompt('enter location', '/api');
        if (!locationDirective || locationDirective == '') {
            alert('aborted');
            return;
        }

        site.locations.push({ address: locationDirective, config: defaultServerLocation });
    }

    deleteLocation(site, node) {
        if (!confirm('delete?'))
            return;

        site.locations = site.locations.filter(e => e != node);
    }

    renameLocation(node) {
        var locationName = prompt('enter new name (rule)', node.address);
        if (!locationName || locationName == '') {
            alert('aborted');
            return;
        }

        node.address = locationName;
    }

    viewNginxLog() {
        this.uiComponent.main.nginxLogs.forEach(log => {
            log.text = 'Loading...';
            fetch('/api/getNginxLog/' + log.file)
                .then(res => res.text())
                .then(ret => { log.text = ret; })
                .catch(err => console.error(err));
        });
    }

    loadVersion() {
        fetch('/api/getVersion')
            .then(res => res.text())
            .then(ret => { this.uiComponent.main.version = ret; })
            .catch(err => console.error(err));
    }

    loadLogrotate() {
        fetch('/api/getLogrotate')
            .then(res => res.text())
            .then(ret => { this.main.logrotate = ret; })
            .catch(err => console.error(err));
    }

    saveLogrotate() {
        fetch('/api/saveLogrotate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ logrotate: this.main.logrotate })
        })
            .then(this.parseJson)
            .then(ret => alert("saved."))
            .catch(this.showError);
    }

    loadAnubisConfig() {
        fetch('/api/getAnubisConfig')
            .then(res => res.text())
            .then(ret => { this.main.anubisConfig = ret; })
            .catch(err => console.error(err));
    }

    saveAnubisConfig() {
        fetch('/api/saveAnubisConfig', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ anubisConfig: this.main.anubisConfig })
        })
            .then(this.parseJson)
            .then(ret => alert("saved."))
            .catch(this.showError);
    }

    updatePreviewConfig() {
        // update preview
        fetch('/api/previewConfig', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ config: JSON.stringify(this.main.nginx) })
        })
            .then(res => res.json())
            .then(ret => {
                this.uiComponent.main.nginxPreview = ret;
            })
            .catch(err => console.error(err));
    }

    async loadConfig() {
        return fetch('/api/getConfig')
            .then(res => {
                if (res.status === 401) {
                    this.handleAjaxError(res, 'error', null);
                    throw new Error('unauthorized');
                }
                this.configVersion = res.headers.get('X-Config-Version');
                return res.json();
            });
    }

    saveConfig(force = false) {
        // check auto renewal for already generated cert
        let checkFailed = false;
        this.main.nginx.cert.forEach(cert => {
            if (this.isWildcardCert(cert)) cert.autoRenewal = 'false';

            if (cert.autoRenewal == "true" &&
                (cert.created == null || !cert.created || cert.created == "")) {
                alert('Only previously issued certificates are eligible for auto renewal: ' + cert.domain);
                checkFailed = true;
            }
        });

        if (checkFailed) {
            alert('abort save.');
            return;
        }

        if (!this.generateEasySites()) return;

        fetch('/api/saveConfig', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ config: JSON.stringify(this.main.nginx, null, '\t'), version: this.configVersion, force })
        })
            .then(this.parseJson)
            .then(ret => {
                if (ret.success) {
                    this.configVersion = ret.version;
                    alert("save success. you can preview config in 'Preview nginx.conf' menu.");
                    this.updatePreviewConfig();
                }
                else if (ret.conflict) {
                    if (confirm("Config was changed by the upstream API or another browser after this page was loaded.\nOK: overwrite it with this page\nCancel: do not save (reload the page to see the changes)"))
                        this.saveConfig(true);
                }
                else {
                    alert(ret.message || 'save failed');
                }
            })
            .catch(this.showError);
    }

    testConfig() {
        fetch('/api/testConfig', { method: 'POST' })
            .then(this.parseJson)
            .then(ret => { alert(ret.stderr); })
            .catch(this.showError);
    }

    applyConfig() {
        if (!confirm('apply to nginx? (will try to gracefully restart)'))
            return;

        fetch('/api/applyConfig', { method: 'POST' })
            .then(this.parseJson)
            .then(ret => {
                this.updatePreviewConfig();

                if (ret.error == null && ret.stdout == "" && ret.stderr == "") {
                    alert("success");
                }
                else {
                    alert(ret.stderr);
                }
            })
            .catch(this.showError);
    }

    renewCertHTTP(item) {
        if (item.domain == 'localhost_nginx_webui') {
            alert("localhost_nginx_webui certificate cannot be renewed.");
            return;
        }

        if (!confirm('Are you sure you want to do HTTP-challenge?'))
            return;

        fetch('/api/renewCertHTTP', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ domain: item.domain, email: item.adminEmail })
        })
            .then(this.parseJson)
            .then(ret => {
                if (!ret.success) {
                    alert(ret.message || 'failed');
                    return;
                }

                this.loadNotifications();
                alert('Started. The result will be shown in notifications (bell icon).');
            })
            .catch(this.showError);
    }

    renewCertDNS(item, wildcard) {
        if (item.domain == 'localhost_nginx_webui') {
            alert("localhost_nginx_webui certificate cannot be renewed.");
            return;
        }

        if (!confirm("Are you sure you want to do DNS-challenge?\n(It is recommended that you be prepared to change your DNS '_acme-challenge' TXT record.)"))
            return;

        fetch('/api/renewCertDNS', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ domain: item.domain, email: item.adminEmail, wildcard: wildcard })
        })
            .then(this.parseJson)
            .then(ret => {
                this.loadNotifications();

                // challenge
                if (Array.isArray(ret)) {
                    if (wildcard && ret.length >= 2) {
                        prompt("set your DNS TXT(_acme-challenge) record (1/2) to:", ret[0]);
                        prompt("set your DNS TXT(_acme-challenge) record (2/2) to:", ret[1]);
                    }
                    else {
                        prompt("set your DNS TXT(_acme-challenge) record to:", ret[0]);
                    }

                    alert("Waiting for the DNS record (up to 30 minutes). The result will be shown in notifications (bell icon).");
                    return;
                }

                // other results are shown in notifications
                if (ret.message) alert(ret.message);
            })
            .catch(this.showError);
    }

    changeCertEmail(item) {
        var newEmail = prompt('enter admin email', 'test@test.com');
        if (!newEmail || newEmail == '') {
            alert('aborted');
            return;
        }

        item.adminEmail = newEmail;
    }

    // 'true' (config) or true (file status)
    isWildcardCert(cert) {
        return "" + cert.wildcard == 'true';
    }

    updateCertListFromFileStatus() {
        fetch('/api/getCertList')
            .then(res => res.json())
            .then((ret) => {
                // update cert list
                this.main.nginx.cert.forEach(cert => {
                    ret.forEach(status => {
                        if (cert.domain == status.domain) {
                            cert.created = status.created;
                            cert.modified = status.modified;
                            cert.wildcard = status.wildcard;
                            if (status.wildcard) cert.autoRenewal = 'false';
                        }
                    });
                });

                // add new cert from file status
                ret.forEach(status => {
                    let found = false;
                    this.main.nginx.cert.forEach(cert => {
                        if (cert.domain == status.domain) {
                            found = true;
                        }
                    });

                    if (!found) {
                        this.main.nginx.cert.push({
                            domain: status.domain,
                            adminEmail: 'notfound@notfound.com',
                            autoRenewal: 'false',
                            wildcard: status.wildcard,
                            created: status.created,
                            modified: status.modified
                        });
                    }
                });
            })
            .catch(err => console.error(err));
    }

    deleteCert(item) {
        if (!confirm('Are you sure you want to delete? (Also Filesystem directory will be removed)'))
            return;

        fetch('/api/deleteCert', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ domain: item.domain })
        })
            .then(res => res.json())
            .then(ret => {
                if (ret.success) {
                    // delete item from list
                    this.main.nginx.cert = this.main.nginx.cert.filter(e => e.domain != item.domain);
                    this.updateCertListFromFileStatus();
                    alert('deleted');
                }
            })
            .catch(err => console.error(err));
    }

    uploadCert() {
        if (!confirm('Are you sure you want to upload? (If file exists, it will be overwritten)'))
            return;

        fetch('/api/uploadCert', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                domain: this.uiComponent.main.certUpload.domain,
                cert: this.uiComponent.main.certUpload.cert,
                key: this.uiComponent.main.certUpload.key
            })
        })
            .then(res => res.json())
            .then(ret => {
                if (ret.success) {
                    this.updateCertListFromFileStatus();
                    alert('upload success');
                    this.uiComponent.main.selectedMenu = 'cert';
                }
            })
            .catch(err => console.error(err));
    }

    loadNotifications() {
        fetch('/api/getNotifications')
            .then(res => {
                if (!res.ok) throw new Error('getNotifications failed: ' + res.status);
                return res.json();
            })
            .then(ret => {
                const main = this.uiComponent.main;

                // toast only what arrived after this page was loaded
                if (this.lastNotificationId !== undefined) {
                    ret.list.filter(e => e.id > this.lastNotificationId && !e.read).reverse().forEach(e => {
                        main.toasts.push(e);
                        setTimeout(() => this.closeToast(e.id), 8000);
                    });
                }

                this.lastNotificationId = Math.max(this.lastNotificationId || 0, ret.list[0]?.id || 0);
                main.notifications = ret.list;
                main.renewingDomains = ret.renewingDomains;
            })
            .catch(err => console.error(err));
    }

    closeToast(id) {
        this.uiComponent.main.toasts = this.uiComponent.main.toasts.filter(e => e.id != id);
    }

    getUnreadCount() {
        return this.uiComponent.main.notifications.filter(e => !e.read).length;
    }

    // called when the menu is closed, so new items stay marked while reading
    markNotificationsRead() {
        if (this.getUnreadCount() == 0) return;

        this.uiComponent.main.notifications.forEach(e => { e.read = true; });
        fetch('/api/markNotificationsRead', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ lastId: this.lastNotificationId })
        }).catch(err => console.error(err));
    }

    formatTime(time) {
        return dayjs(time).format('YYYY-MM-DD HH:mm');
    }

    getNotificationBadge(level) {
        return { success: 'badge-success', warning: 'badge-warning', error: 'badge-error' }[level] || 'badge-info';
    }

    addChartValue(id, value) {
        chartInstanceMap[id].addChartData(dayjs().format("HH:mm:ss"), value);
        this.uiComponent.main.chartValues[id] = value;
    }

    formatChartValue({ id, unit, digits }) {
        const value = this.uiComponent.main.chartValues[id];
        return Number.isFinite(value) ? `${value.toFixed(digits)} ${unit}` : '-';
    }

    formatCount(value) {
        return Number.isFinite(value) ? value.toLocaleString('en-US') : '-';
    }

    // bar length compared to the busiest backend
    getBackendBarWidth(node) {
        const counts = this.uiComponent.main.connectionSummary.upstreams.flatMap(e => e.nodes.map(ee => ee.connections || 0));
        return `${(node.connections || 0) / Math.max(1, ...counts) * 100}%`;
    }

    updateStatus() {
        fetch('/api/getCurrentLoad')
            .then(res => {
                if (res.status === 401) {
                    this.handleAjaxError(res, 'error', null);
                    throw new Error('unauthorized');
                }
                return res.json();
            })
            .then((ret) => {
                this.addChartValue('cpuLoad', ret.cpuLoad);
                this.addChartValue('memLoad', ret.memLoad);
                this.addChartValue('diskLoad', ret.diskLoad);
            })
            .catch(err => { if (err.message !== 'unauthorized') this.handleAjaxError(err, 'error', null); });

        fetch('/api/getNetworkBytes')
            .then(res => {
                if (res.status === 401) {
                    this.handleAjaxError(res, 'error', null);
                    throw new Error('unauthorized');
                }
                return res.json();
            })
            .then((ret) => {
                this.addChartValue('receivedMbps', ret.rx * 8 / 1024 / 1024);
                this.addChartValue('sentMbps', ret.tx * 8 / 1024 / 1024);
            })
            .catch(err => { if (err.message !== 'unauthorized') this.handleAjaxError(err, 'error', null); });

        fetch('/api/getNginxStatus')
            .then(res => res.text())
            .then(ret => {
                ret = ret.split("\n");
                this.uiComponent.main.nginxStatus = {
                    activeConnections: +ret[0].split("Active connections: ").join(""),
                    acceptRequests: +ret[2].split(" ")[1],
                    handledRequests: +ret[2].split(" ")[2],
                    totalRequests: +ret[2].split(" ")[3],
                    readingConnections: +ret[3].split(" ")[1],
                    writingConnections: +ret[3].split(" ")[3],
                    waitingConnections: +ret[3].split(" ")[5]
                };

                this.addChartValue('readingConnections', this.uiComponent.main.nginxStatus.readingConnections);
                this.addChartValue('writingConnections', this.uiComponent.main.nginxStatus.writingConnections);
                this.addChartValue('waitingConnections', this.uiComponent.main.nginxStatus.waitingConnections);
            })
            .catch(err => console.error(err));

        this.updateCertListFromFileStatus();
        this.loadNotifications();

        fetch('/api/getConnectionSummary')
            .then(res => {
                if (res.status === 401) {
                    this.handleAjaxError(res, 'error', null);
                    throw new Error('unauthorized');
                }
                if (!res.ok) throw new Error('getConnectionSummary failed: ' + res.status);
                return res.json();
            })
            .then(ret => { this.uiComponent.main.connectionSummary = ret; })
            .catch(err => {
                this.uiComponent.main.connectionSummary = emptyConnectionSummary();
                console.error(err);
            });
    }

    // login.html
    initLoginPage() {
        (this.uiComponent.login.user ? login_password : login_user).focus();

        fetch('/api/checkLogin', { method: 'POST' })
            .then(res => { if (res.ok) location.replace('./index.html'); })
            .catch(err => console.error(err));
    }

    onChangeThemeSelect() {
        if (this.uiComponent.main.theme == '') {
            this.$nextTick(() => {
                document.documentElement.removeAttribute('data-theme');
                localStorage.removeItem('theme');
                console.log('ok');
            });
        }
    }

    loadSections() {
        const promises = [];

        for (const section of this.$refs.sectionContainer.children) {
            const name = section.dataset.sectionName;

            promises.push(
                fetch(`section_${name}.html`)
                    .then(res => res.text())
                    .then(html => { section.innerHTML = html; Alpine.initTree(section); })
                    .catch(() => { section.innerHTML = '<div style="color:red;">failed to load</div>'; })
            );
        };

        return Promise.all(promises);
    }

    onSorted(itemIndexPlusOne, position, container, key) {
        const list = container[key];
        container[key] = [];
        const itemIndex = itemIndexPlusOne - 1;
        const [item] = list.splice(itemIndex, 1);
        list.splice(position, 0, item);
        this.$nextTick(() => {
            container[key] = list;
        });
    }

    init() {
        if (location.pathname.endsWith('login.html')) {
            return;
        }

        // load sections
        this.$nextTick(() => {
            this.loadSections().then(() => {
                this.loadVersion();
                this.loadUsers();

                this.loadLogrotate();
                this.loadAnubisConfig();

                this.loadConfig().then((config) => {
                    config.blockedIps ??= []; // config saved by an older version
                    this.main.nginx = config;
                    this.updateStatus();
                    setInterval(() => this.updateStatus(), 5000);
                    this.updatePreviewConfig();
                    chartGroups.flatMap(e => e.charts).forEach(e => {
                        chartInstanceMap[e.id] = new ChartHandler(document.getElementById(e.id), e);
                    });
                });
            });
        });
    }
}


// global initialize -------------------------------------------------
window.Alpine = Alpine;
Alpine.plugin(sort);
Alpine.data('app', () => { return new FrontendApp(); });
Alpine.start();
