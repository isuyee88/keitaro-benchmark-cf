FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    git curl ca-certificates jq ripgrep gnupg openssh-client \
    python3 python3-pip python3-venv \
    sqlite3 fd-find tree lsof procps iproute2 dnsutils \
    zip unzip xz-utils less nano build-essential \
    && ln -sf /usr/bin/fdfind /usr/local/bin/fd \
    && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
       | dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg \
    && chmod go+r /usr/share/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
       > /etc/apt/sources.list.d/github-cli.list \
    && apt-get update && apt-get install -y --no-install-recommends gh \
    && npx -y playwright@latest install-deps chromium \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/* /root/.npm/_cacache

RUN corepack enable && npm install -g wrangler@latest tsx@latest --no-audit --no-fund \
    && rm -rf /root/.npm/_cacache

WORKDIR /workspace
RUN git config --global --add safe.directory '*' \
    && git config --global init.defaultBranch main \
    && git config --global pull.rebase false

CMD ["sleep", "infinity"]
