# syntax=docker/dockerfile:1
ARG ANUBIS_VERSION=1.29.1

# Download anubis package
FROM scratch AS anubis
ARG ANUBIS_VERSION
ADD https://github.com/TecharoHQ/anubis/releases/download/v${ANUBIS_VERSION}/anubis_${ANUBIS_VERSION}_amd64.deb /anubis.deb

# Latest Node.js
FROM node:trixie-slim AS node


# Build admin app
FROM node AS admin-build
WORKDIR /admin
# Install dependencies first so this layer is reused when only sources change
COPY admin/package.json admin/package-lock.json ./
COPY admin/backend/package.json ./backend/
COPY admin/frontend/package.json ./frontend/
RUN npm install
COPY admin ./
RUN npm run build
RUN npm run cleanBuild

# Final image
FROM nginx:trixie
EXPOSE 80 443

# Install packages (libatomic1 is required by recent Node.js)
# Change APT_CACHE_KEY to refresh cached packages
ARG APT_CACHE_KEY=none
RUN echo "apt cache key: ${APT_CACHE_KEY}" \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      git libatomic1 cron logrotate procps net-tools bind9-dnsutils \
 && rm -rf /var/lib/apt/lists/*

# Install anubis without keeping the .deb
RUN --mount=type=bind,from=anubis,source=/anubis.deb,target=/tmp/anubis.deb \
    apt-get install -y --no-install-recommends /tmp/anubis.deb

# Copy Node.js and npm
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && node -v && npm -v && npx -v

# Copy configs and app
COPY container_files/default_nginx.conf container_files/default_config.json container_files/default_anubis.yaml /default_config/
COPY container_files/default_nginx.conf /etc/nginx/nginx.conf
COPY container_files/anubis.conf /etc/nginx/anubis.conf
COPY --chmod=755 container_files/entrypoint.sh /entrypoint.sh
COPY --from=admin-build /admin /admin

RUN mkdir -p /data/cert && rm -f /var/log/nginx/*

WORKDIR /admin
ENTRYPOINT ["/entrypoint.sh"]
