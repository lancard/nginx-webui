# NGINX WebUI

[![Build Status](https://github.com/lancard/nginx-webui/actions/workflows/build-docker.yml/badge.svg)](https://github.com/lancard/nginx-webui/actions/workflows/build-docker.yml)
![GitHub package.json version (branch)](https://img.shields.io/github/package-json/v/lancard/nginx-webui/master?filename=admin%2Fpackage.json)
![Repo Size](https://img.shields.io/github/repo-size/lancard/nginx-webui)
![File Count](https://img.shields.io/github/directory-file-count/lancard/nginx-webui)
[![GHCR](https://img.shields.io/badge/ghcr.io-lancard%2Fnginx--webui-blue?logo=github)](https://github.com/lancard/nginx-webui/pkgs/container/nginx-webui)

> **Manage NGINX like a pro, without touching the terminal.**  
> Web UI for NGINX with full config control, Let's Encrypt, Anubis bot protection and a drain API for zero-downtime deployments.

![](./screenshot/nginx-webui-character.png)

![Demo: dashboard, draining a backend server, domain handlers, blocked IPs, certificates and 2FA](./screenshot/demo.gif)

## Why NGINX WebUI?

- **Deploy without dropping connections.** Drain a backend server with one API call, wait until its connection count reaches 0, then replace it. Works with Jenkins, GitHub Actions or a plain `curl` ([example](#api-for-cicd)).
- **It is still your NGINX.** Write any directive you need, preview the generated `nginx.conf`, and test it. A config that fails the test is never applied.
- **Bot and abuse protection included.** [Anubis](https://github.com/TecharoHQ/anubis) against AI crawlers and scrapers, an IP block list, and ready-to-use rate limit examples.
- **See where connections go.** The dashboard shows live connections per backend server, so you know when a server is really idle.
- **One container.** NGINX, certificates, log rotation and the admin UI run together. No external database.


## Features

- **Easy and advanced modes**: set up a domain with a simple form (HTTPS, paths, redirects, WebSocket), or switch to writing the NGINX directives yourself.
- Automatic [Let's Encrypt](https://letsencrypt.org) certificate issuance & renewal (incl. DNS challenge)
- Integrated WAF with Anubis: Protect your applications with intelligent request filtering and attack mitigation.
- Anti-Crawling & Bot Protection: Block unwanted scrapers and abusive traffic with adaptive [Anubis](https://github.com/TecharoHQ/anubis) rules.
- **Path Rewriting & Redirects**: Fine-grained control over request rewriting and redirect rules.
- **Static File Hosting**: Easily expose folders with access control.
- CI/CD-friendly API to enable/drain/disable upstream backends  
- [Logrotate](https://github.com/logrotate/logrotate) configuration via UI  
- Superuser/admin mode for advanced NGINX config  
- Designed for managing **multiple domains** and **teams**  
- Non-disruptive deployments using Jenkins or other CI/CD tools  
- Built with **full ES Modules (ESM)** for modern, modular Node.js architecture  
- **Responsive, mobile-friendly UI** that adapts to desktop, tablet, and phone layouts  
- **Lightweight and minimal UI stack**: [tailwind](https://tailwindcss.com), [daisyui](https://daisyui.com) etc. (no heavy frameworks)  
- Instant config reload & validation - UI-triggered NGINX config test + reload  
- **certificate data persisted in Docker volumes**, ready for production
- Easy setup with production-grade **Docker-Compose**
- **NGINX Status Dashboard**: Real-time stats including active OS-level connections.
- **Dark Mode & Themes**: Modern UI with theme switching support.
- **Backend Health Check**: Ping and verify backend server availability.
- Nginx access / error log display. The admin tool (port 81) has its own logs: `admin_access.log` and `admin_error.log`.
- **Users & 2FA**: multiple login accounts (all with full permission) and optional two-factor authentication (TOTP) with an authenticator app.
- **IP Blocking**: block IPs or CIDR ranges in all sites from one page.
- **Notifications**: certificate renewal results, certificates about to expire, upstream API calls and log rotation failures.

## Video Tutorials

- **Install & Load-Balancer Setup**  
  [![Install and Setup](https://img.youtube.com/vi/3SEdU_Jj5IM/mqdefault.jpg)](https://www.youtube.com/watch?v=3SEdU_Jj5IM)
  
- **CI/CD + Non-disruptive Deployment**  
  [![Jenkins Integration](https://img.youtube.com/vi/UaJF-s2AuZo/mqdefault.jpg)](https://www.youtube.com/watch?v=UaJF-s2AuZo)

- **Let's Encrypt Certificate Renewal**  
  [![Cert Renewal](https://img.youtube.com/vi/O12f2PYPCpU/mqdefault.jpg)](https://www.youtube.com/watch?v=O12f2PYPCpU)

## Quick Setup

1. Install Docker and Docker-Compose

- [Docker Install documentation](https://docs.docker.com/install/)
- [Docker-Compose Install documentation](https://docs.docker.com/compose/install/)

2. Create a docker-compose.yml file similar to this:

```yml
version: '3.7'
services:
  nginx-webui:
    image: ghcr.io/lancard/nginx-webui
    container_name: nginx-webui
    environment:
      - TZ=Asia/Seoul
    ulimits:
      memlock:
        soft: -1
        hard: -1
    restart: always
    ports:
      - 80:80
      - 81:81
      - 443:443
    volumes:
      - nginx-webui-data:/data
      - nginx-webui-log:/var/log/nginx

volumes:
  nginx-webui-data:
  nginx-webui-log:
```

3. Set environment variable if you need (it not set, nginx-webui will generate keys automatically and you can find keys in docker logs)
```
JWT_SECRET=abcdefgh
JWT_EXPIRES_IN=1h
TRUST_PROXY=1
STICKY_ROUTE_PLAIN=false
```
Setting JWT_SECRET is beneficial in scenarios such as server reboots or when load balancing across multiple nginx-webui servers.
To obtain the real IP address of the client, set the TRUST_PROXY environment variable. (Specify how many proxies are in front of the server.)
Setting STICKY_ROUTE_PLAIN to 'true' puts the real backend address in the sticky cookie instead of a hash, which helps debugging. (Addresses longer than 32 characters are still hashed.) It exposes internal addresses to clients, so do not use it in production.

4. Run docker-compose

```bash
docker-compose up -d
docker-compose logs # for check admin password
```

5. Log in to the Admin UI

The 'administrator' user password is randomly generated by first time.
you can check it by 'docker-compose logs'

When your docker container is running, connect to it on port `81` for the admin interface.

> **Do not expose port `81` to the internet.** Anyone who gets in can change the whole nginx configuration. Allow it only from your internal network or VPN, or publish it only to localhost with `127.0.0.1:81:81`.

(The connection is secured with a self-signed certificate. If you receive a security warning message, ignore it and continue)

[https://127.0.0.1:81](http://127.0.0.1:81)

Default Admin User:
```
id: administrator
password: (get it from docker-compose logs)
```

6. Setup Config

Add your backend servers in 'Backend(Origin) Servers' and your domains in 'Domain/URL Handlers'. Then press the buttons in order: save, test, apply.

7. <a id="api-for-cicd"></a>Use API for CI/CD

```
curl --insecure -H "Authorization: Bearer ${token}" "https://localhost:81/api/upstream/${upstream-name}/${backend-address}/enable"
curl --insecure -H "Authorization: Bearer ${token}" "https://localhost:81/api/upstream/${upstream-name}/${backend-address}/disable"
curl --insecure -H "Authorization: Bearer ${token}" "https://localhost:81/api/upstream/${upstream-name}/${backend-address}/drain"
curl --insecure -H "Authorization: Bearer ${token}" "https://localhost:81/api/upstream/${upstream-name}/${backend-address}/connections"
```

To stop a backend safely, drain it, wait until `connections` returns `0`, then disable it:

```bash
api="https://localhost:81/api/upstream/${upstream}/${backend}"
auth="Authorization: Bearer ${token}"

set -e
curl -fsk -H "$auth" "$api/drain"
# wait up to 10 minutes
for i in $(seq 120); do
  sleep 5
  [ "$(curl -fsk -H "$auth" "$api/connections")" = "0" ] && break
done
curl -fsk -H "$auth" "$api/disable"
```

## Reset password

```
cd /admin
npm run password
```

This resets only the 'administrator' user. Other users can be reset in the 'Users / 2FA' menu.

New passwords need at least 10 characters with both letters and numbers (or symbols). Easy words (password, qwerty, 12345, etc) and the username are not allowed. Existing passwords keep working.

## Two-factor authentication (2FA)

Each user can turn it on in the 'Users / 2FA' menu. If you lose your phone, another user can turn it off there. To turn it off for 'administrator' without logging in:

```
cd /admin
npm run disable2fa
```

- The server time must be correct, because codes are based on time (up to 30 seconds of difference is allowed).
- 2FA secrets are stored in `/data/password.json`. Keep this file and its backups private.
- The upstream API for CI/CD uses its own key and is not affected.

## Migration Guide

If you're upgrading from a previous version, please refer to the [MIGRATION.md](./MIGRATION.md) for detailed steps and compatibility notes.

## Install sshd for development (for contribution)

- Create a volume and make id_rsa.pub file then attach the volume to /root/.ssh
- It will open ssh server automatically.
- change directory /root/nginx-webui/admin
- execute 'npm run watch'
- it will open 7777 port

## Built With

- server side (backend): npm, nodejs, express
- client side (frontend): alpinejs, daisyui, tailwind, esbuild, dayjs, chart.js

## Contributing

Feel free to make PR!
Don't forget to give the project a star! Thank you!

1. Fork the Project
2. Create your Feature Branch (`git checkout -b feature/AmazingFeature`)
3. Commit your Changes (`git commit -m 'Add some AmazingFeature'`)
4. Push to the Branch (`git push origin feature/AmazingFeature`)
5. Open a Pull Request

## Contributor License Agreement

For easy license management and legal dispute avoidance, the contributing codes are attributed to the author and all rights are attributed to the author. In addition, the MIT license is maintained. If you don't want it, please don't make PR.

## License

MIT License
