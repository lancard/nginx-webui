# migration guide

## 1.1.X to 1.3.X
- pull image and recreate.
- check docker logs and you can find administrator's new password.
- delete session volume. (it moved to JWT token in 1.3.X version)
- nginx-webui login (:81 port)
- check cert menu and re-issue cert if you need.
- that's all!

## 1.3.X to 1.4.X or 1.5.X
- pull image and recreate.
- if you need, add anubis rule to your location config.
- that's all!

## 1.5.X to 1.6.X
- pull image and recreate.
- renew all certs in cert menu.
- change cert directory to '/data/cert/(domain)' in Domain/URL Handlers

## 1.6.X to 1.7.X
- pull image and recreate.

## 1.7.X to 1.8.X
- change image to 'ghcr.io/lancard/nginx-webui' in docker-compose.yml, then pull image and recreate.
- press 'Apply nginx config' once.
- certs are now renewed every month. wildcard certs are not renewed automatically: renew them by DNS (wildcard) in cert menu.
- upstream names allow only A-Z a-z 0-9 _ . - (max 64 characters).
- optional: new installs have slow connection timeouts and 429 limit status by default. existing installs keep their own config: to use them, add these to HTTP Directive.
  - client_header_timeout 15s;
  - client_body_timeout 15s;
  - limit_req_status 429;
  - limit_conn_status 429;

## 1.8.X to 1.9.X
- pull image and recreate.
- you can add users and turn on 2FA in 'Users / 2FA' menu (optional).
- changing a password now logs out the other sessions of that user.
- press 'Apply nginx config' once to write port 81 logs to admin_access.log and admin_error.log. if you changed the logrotate config, check that it covers '/var/log/nginx/*.log'.

## 1.9.X to 1.10.X
- pull image and recreate.
- existing domain handlers stay in advanced mode. new ones start in easy mode.
