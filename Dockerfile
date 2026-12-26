ARG ANUBIS_VERSION=1.29.1

FROM scratch AS anubis
ARG ANUBIS_VERSION
ADD https://github.com/TecharoHQ/anubis/releases/download/v${ANUBIS_VERSION}/anubis_${ANUBIS_VERSION}_amd64.deb /anubis.deb

FROM nginx:trixie
EXPOSE 80 443

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      nodejs npm cron logrotate procps net-tools bind9-dnsutils \
 && rm -rf /var/lib/apt/lists/*

# deb 파일을 이미지에 남기지 않고 설치
RUN --mount=type=bind,from=anubis,source=/anubis.deb,target=/tmp/anubis.deb \
    apt-get install -y --no-install-recommends /tmp/anubis.deb

# system configuration
RUN echo "net.ipv4.tcp_fin_timeout=3" >> /etc/sysctl.conf

# copy and config
COPY container_files/default_nginx.conf /default_config/default_nginx.conf
COPY container_files/default_config.json /default_config/default_config.json
COPY container_files/default_anubis.yaml /default_config/default_anubis.yaml
COPY container_files/anubis.conf /etc/nginx/anubis.conf
RUN cp /default_config/default_nginx.conf /etc/nginx/nginx.conf
COPY admin /admin
COPY container_files/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
RUN mkdir -p /data/cert
RUN rm -f /var/log/nginx/*

# change to node folder
WORKDIR /admin
RUN npm install -g esbuild
RUN npm install
RUN npm run build
RUN npm run cleanBuild

ENTRYPOINT ["/entrypoint.sh"]
