FROM node:26.13.1-bookworm-slim@sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9 AS base

FROM base AS dependencies
WORKDIR /opt/matato
COPY package.json package-lock.json ./
COPY pi-package/package.json pi-package/package-lock.json ./pi-package/
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-audit --no-fund \
    && npm ci --prefix pi-package --ignore-scripts --no-audit --no-fund

FROM dependencies AS build
COPY . .
ARG MATATO_PI_VERSION
RUN if [ -n "$MATATO_PI_VERSION" ]; then npm pkg set version="$MATATO_PI_VERSION"; fi \
    && npm run build:server \
    && npm prune --offline --omit=dev --ignore-scripts --no-audit --no-fund

# Keep the Pi binary and its locked runtime tree, not the extension test tools.
WORKDIR /opt/matato/pi-package
RUN npm pkg set "dependencies.@earendil-works/pi-coding-agent=$(node -p 'require("./package.json").devDependencies["@earendil-works/pi-coding-agent"]')" \
    && npm pkg delete devDependencies peerDependencies dependencies.@libpdf/core \
    && npm prune --offline --omit=dev --ignore-scripts --no-audit --no-fund

FROM base AS server
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates chromium fd-find fonts-noto-cjk fonts-noto-color-emoji git procps ripgrep socat util-linux \
    && ln -s /usr/bin/fdfind /usr/local/bin/fd \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/matato
COPY --from=build /opt/matato/package.json ./
COPY --from=build /opt/matato/node_modules ./node_modules
COPY --from=build /opt/matato/dist ./dist
COPY container/browser/worker.sh ./container/browser/worker.sh
# Headless hosts can extract version-matched deployment files without installing Desktop.
COPY compose.yaml ./deployment/
COPY container/browser/chromiumSeccomp.json container/browser/seccompLicense.txt container/browser/LICENSE.moby ./deployment/container/browser/
COPY deploy ./deployment/deploy
COPY --from=build /opt/matato/pi-package/node_modules /opt/pi/node_modules
ENV MATATO_CONTAINER=1 NODE_ENV=production OTEL_ENDPOINT="" PATH="/opt/pi/node_modules/.bin:${PATH}"
USER node
ENTRYPOINT ["node", "/opt/matato/dist/server/main.js"]
