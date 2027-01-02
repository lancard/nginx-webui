// Easy mode of Domain/URL Handlers.
// The form values are kept in 'site.easy', and the nginx text is generated into the same fields
// that advanced mode uses (siteConfig, locations), so the backend does not need to know about it.

// action: HTTP status
const redirects = { redirect: 301, redirect_temp: 302 };

export function isRedirect(action) {
    return action in redirects;
}

export function createEasySite(serverName, upstreams, certs) {
    const certDomain = findCertDomain(serverName, certs);

    return {
        https: !!certDomain,
        certDomain,
        redirectHttp: true,
        routes: [createRoute('/', upstreams)],
        websocket: true,
        maxBodySize: '10G',
        timeout: 900,
        extra: ''
    };
}

export function createRoute(path, upstreams) {
    return { path, action: 'proxy', upstream: upstreams[0]?.upstreamName || '', url: '' };
}

// certificate of the domain itself, or a wildcard certificate of the parent domain
export function findCertDomain(serverName, certs) {
    const [domain = ''] = serverName.trim().split(/\s+/);
    const parent = domain.split('.').slice(1).join('.');
    const cert = certs.find(e => e.domain == domain) || certs.find(e => e.wildcard === true && e.domain == parent);
    return cert?.domain || '';
}

// returns error messages
export function validateEasySite({ serverName, easy }, upstreams, certs) {
    const errors = [];
    const paths = easy.routes.map(e => e.path);

    if (!/^[^\s;{}"',]+(\s+[^\s;{}"',]+)*$/.test(serverName.trim())) errors.push('enter domain names separated by spaces.');
    if (easy.https && !certs.some(e => e.domain == easy.certDomain)) errors.push('select a certificate, or turn off HTTPS.');
    if (!/^\d+[kmg]?$/i.test(easy.maxBodySize)) errors.push('max upload size must be like 100M or 10G.');
    if (!/^[1-9]\d{0,5}$/.test(easy.timeout)) errors.push('timeout must be a number of seconds.');
    if (paths.length == 0) errors.push('add at least one path.');

    easy.routes.forEach(({ path, action, upstream, url }, index) => {
        if (!/^\/[^\s;{}"']*$/.test(path)) errors.push(`path '${path}' must start with '/' and have no spaces.`);
        if (paths.indexOf(path) != index) errors.push(`path '${path}' is duplicated.`);
        if (action == 'proxy' && !upstreams.some(e => e.upstreamName == upstream)) errors.push(`select a server group for '${path}'.`);
        if (isRedirect(action) && !/^(https?:\/\/[^\s;{}"']+|\/[^\s;{}"']*)$/.test(url)) errors.push(`redirect address for '${path}' must start with http://, https:// or '/'.`);
    });

    return errors;
}

export function generateEasySite({ easy }) {
    const server = ['listen 80;', 'listen [::]:80;'];

    if (easy.https) {
        server.push('listen 443 ssl;', 'listen [::]:443 ssl;',
            `ssl_certificate /data/cert/${easy.certDomain}/fullchain.pem;`,
            `ssl_certificate_key /data/cert/${easy.certDomain}/privkey.pem;`);
    }

    server.push('', `client_max_body_size ${easy.maxBodySize};`);

    if (easy.websocket) {
        server.push('', '# WebSocket', 'set $easy_connection "";', 'if ($http_upgrade) { set $easy_connection "upgrade"; }');
    }
    if (easy.extra.trim()) {
        server.push('', '# additional directives', easy.extra.trim());
    }

    return {
        siteConfig: server.join('\n') + '\n',
        locations: easy.routes.map(route => ({ address: route.path, config: generateLocation(route, easy) }))
    };
}

function generateLocation({ action, upstream, url }, easy) {
    if (isRedirect(action)) return `return ${redirects[action]} ${url};\n`;

    const lines = [];

    // per location, not per server: the acme-challenge location must stay reachable over HTTP
    if (easy.https && easy.redirectHttp) {
        lines.push('if ($scheme = http) { return 301 https://$host$request_uri; }', '');
    }

    lines.push(`set $backend            http://${upstream};`,
        'proxy_pass              $backend;',
        '',
        'proxy_set_header        Host $host:$server_port;',
        'proxy_set_header        X-Real-IP $remote_addr;',
        'proxy_set_header        X-Forwarded-For $proxy_add_x_forwarded_for;',
        'proxy_set_header        X-Forwarded-Proto $scheme;');

    if (easy.websocket) {
        lines.push('proxy_set_header        Upgrade $http_upgrade;',
            'proxy_set_header        Connection $easy_connection;');
    }

    lines.push('',
        'proxy_http_version 1.1;',
        'proxy_request_buffering off;',
        'proxy_buffering off;',
        '',
        'proxy_connect_timeout 5s;',
        `proxy_send_timeout ${easy.timeout}s;`,
        `proxy_read_timeout ${easy.timeout}s;`,
        `send_timeout ${easy.timeout}s;`);

    return lines.join('\n') + '\n';
}
