#!/bin/bash
set -e

# no password file
if [ ! -f /data/password.json ]
then
    # generate password
    npm run password
fi

# check self-signed cert
if [ -d /data/cert/localhost_nginx_webui ]
then
    echo "self-signed cert exist"
else
    # make directory
    mkdir -p /data/cert/localhost_nginx_webui

    # generate self-signed
    openssl req -x509 -nodes -days 36500 -subj "/C=CA/ST=QC/O=Company Inc/CN=localhost" -newkey rsa:2048 -keyout /data/cert/localhost_nginx_webui/privkey.pem -out /data/cert/localhost_nginx_webui/fullchain.pem
fi

# copy config back to nginx (for update engine)
if [ -f /data/nginx.conf ]
then
    cp /data/nginx.conf /etc/nginx/nginx.conf
else
    # copy default config
    cp /default_config/default_config.json /data/config.json
    cp /default_config/default_nginx.conf /data/nginx.conf
    cp /data/nginx.conf /etc/nginx/nginx.conf
fi

# copy config back to nginx (for update engine)
if [ -f /data/anubis.yaml ]
then
    echo "already have anubis config. skipping copy."
else
    # copy default anubis config
    cp /default_config/default_anubis.yaml /data/anubis.yaml
fi

# copy logrotate config data (for update engine)
if [ -f /data/logrotate.conf ]
then
    echo "already have logrotate config. skipping copy."
else
    # copy default logrotate config
    cp /etc/logrotate.d/nginx /data/logrotate.conf
fi

if [ -f /root/.ssh/id_rsa.pub ]; then
    echo "id_rsa.pub detected."

    # install openssh-server
    if ! command -v sshd >/dev/null 2>&1; then
        echo "Installing openssh-server..."
        export DEBIAN_FRONTEND=noninteractive
        apt-get update -qq
        apt-get install -y -qq openssh-server
        
        echo "Configuring SSH..."
        # make var run dir
        mkdir -p /var/run/sshd
        # ssh host key
        ssh-keygen -A
        # allow root login
        sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin yes/' /etc/ssh/sshd_config
    fi

    echo "Starting sshd..."
    /usr/sbin/sshd
    echo "sshd started."

    if [ ! -d /root/nginx-webui ]; then
        # clone git
        git clone git@github.com:lancard/nginx-webui.git /root/nginx-webui || true
        (cd /root/nginx-webui/admin && npm install)
    fi
else
    echo "id_rsa.pub not detected. Skipping SSH setup."
    exec "$@"
fi

/docker-entrypoint.sh

# restart admin tool if it stops
(while true; do npm run start || true; sleep 2; done) &
anubis -target http://localhost:5000/ -policy-fname=/data/anubis.yaml > /var/log/anubis.log 2>/var/log/anubis.log &

nginx -g "daemon off;"
