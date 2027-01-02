// Easy mode of Domain/URL Handlers.
// The server part (site.easy) and each location (location.easy) keep their own form values.
// The nginx text is generated into the same fields that advanced mode uses (siteConfig, config).

// action: HTTP status
const redirects = { redirect: 301, redirect_temp: 302 };

export function isRedirect(action) {
    return action in redirects;
}

// certificate of the domain itself, or a wildcard certificate of the parent domain
export function findCertDomain(serverName, certs) {
    const [domain = ''] = serverName.trim().split(/\s+/);
    const parent = domain.split('.').slice(1).join('.');
    const cert = certs.find(e => e.domain == domain) || certs.find(e => e.wildcard === true && e.domain == parent);
    return cert?.domain || '';
}

// server part --------------------------------------------------------
export function createServer(serverName, certs) {
    const certDomain = findCertDomain(serverName, certs);
    return { https: !!certDomain, certDomain, redirectHttp: true, maxBodySize: '10G', extra: '' };
}

// returns error messages
export function validateServer({ serverName, easy }, certs) {
    const errors = [];
    if (!/^[^\s;{}"',]+(\s+[^\s;{}"',]+)*$/.test(serverName.trim())) errors.push('enter domain names separated by spaces.');
    if (easy.https && !certs.some(e => e.domain == easy.certDomain)) errors.push('select a certificate, or turn off HTTPS.');
    if (!/^\d+[kmg]?$/i.test(easy.maxBodySize)) errors.push('max upload size must be like 100M or 10G.');
    return errors;
}

export function generateServer(easy) {
    const lines = ['listen 80;', 'listen [::]:80;'];

    if (easy.https) {
        lines.push('listen 443 ssl;', 'listen [::]:443 ssl;',
            `ssl_certificate /data/cert/${easy.certDomain}/fullchain.pem;`,
            `ssl_certificate_key /data/cert/${easy.certDomain}/privkey.pem;`);
    }

    if (easy.https && easy.redirectHttp) {
        lines.push('',
            '# redirect HTTP to HTTPS, except for certificate issuance',
            'set $webui_redirect "";',
            'if ($scheme = http) { set $webui_redirect "1"; }',
            'if ($uri ~ "^/[.]well-known/acme-challenge") { set $webui_redirect ""; }',
            'if ($webui_redirect) { return 301 https://$host$request_uri; }');
    }

    lines.push('', `client_max_body_size ${easy.maxBodySize};`);
    return finish(lines, easy.extra);
}

// location -----------------------------------------------------------
export function createLocation(upstreams) {
    return { action: 'proxy', upstream: upstreams[0]?.upstreamName || '', url: '', websocket: true, timeout: 900, extra: '' };
}

// returns error messages
export function validateLocation({ action, upstream, url, timeout }, upstreams) {
    if (isRedirect(action)) {
        return /^(https?:\/\/[^\s;{}"']+|\/[^\s;{}"']*)$/.test(url) ? [] : ["redirect address must start with http://, https:// or '/'."];
    }

    const errors = [];
    if (!upstreams.some(e => e.upstreamName == upstream)) errors.push('select a server group.');
    if (!/^[1-9]\d{0,5}$/.test(timeout)) errors.push('timeout must be a number of seconds.');
    return errors;
}

export function generateLocation({ action, upstream, url, websocket, timeout, extra }) {
    if (isRedirect(action)) return finish([`return ${redirects[action]} ${url};`], extra);

    const lines = [
        `set $backend            http://${upstream};`,
        'proxy_pass              $backend;',
        '',
        'proxy_set_header        Host $host:$server_port;',
        'proxy_set_header        X-Real-IP $remote_addr;',
        'proxy_set_header        X-Forwarded-For $proxy_add_x_forwarded_for;',
        'proxy_set_header        X-Forwarded-Proto $scheme;'
    ];

    if (websocket) {
        // the variable is defined by admin/backend/modules/nginx-handler.js
        lines.push('proxy_set_header        Upgrade $http_upgrade;',
            'proxy_set_header        Connection $webui_connection_upgrade;');
    }

    lines.push('',
        '# Required for new HTTP-based CLI',
        'proxy_http_version 1.1;',
        'proxy_request_buffering off;',
        'proxy_buffering off; # Required for HTTP-based CLI to work over SSL',
        '',
        '# timeout',
        'proxy_connect_timeout 5s;',
        `proxy_send_timeout ${timeout}s;`,
        `proxy_read_timeout ${timeout}s;`,
        `send_timeout ${timeout}s;`);

    return finish(lines, extra);
}

function finish(lines, extra) {
    if (extra.trim()) lines.push('', '# additional directives', extra.trim());
    return lines.join('\n') + '\n';
}

// 1.10.0 and 1.10.1 kept the locations in site.easy.routes
export function upgradeSite(site) {
    if (!site.easy?.routes) return;

    const { routes, websocket, timeout, ...server } = site.easy;
    site.easy = server;
    site.locations = routes.map(({ path, action, upstream, url }) =>
        ({ address: path, config: '', easy: { action, upstream, url, websocket, timeout, extra: '' } }));
}
