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
RUN <<'BUILD'
set -eu
export PATH="$PWD/node_modules/.bin:$PATH"
if [ -n "$MATATO_PI_VERSION" ]; then npm pkg set version="$MATATO_PI_VERSION"; fi

vite build
esbuild src/server/main.ts src/browser/companion/gateway.ts src/browser/companion/worker.ts \
    --outbase=src --outdir=dist --bundle --platform=node \
    --target=node22 --format=esm --packages=external --external:../../package.json --sourcemap
mkdir -p dist/storage
cp -R src/storage/migrations dist/storage/

# Bundle Pi extensions and the separate PDF worker, then ship only their runtime manifest.
esbuild pi-package/extensions/*.ts --outdir=dist/piPackage/extensions --bundle \
    --platform=node --target=node22 --format=esm --external:@earendil-works/pi-coding-agent
esbuild pi-package/extensions/pdf/worker.ts --outfile=dist/piPackage/extensions/pdf/worker.js \
    --bundle --platform=node --target=node22 --format=esm \
    --banner:js="import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"
cp pi-package/node_modules/@libpdf/core/LICENSE.md dist/piPackage/extensions/pdf/LICENSE.LibPDF.md
cp -R pi-package/skills dist/piPackage/
node -e '
  const { pi } = require("./pi-package/package.json");
  pi.extensions = pi.extensions.map(file => file.replace(/\.ts$/, ".js"));
  console.log(JSON.stringify({name: "matato-pi-tools", version: require("./package.json").version, private: true, type: "module", pi}));
' > dist/piPackage/package.json
npm prune --offline --omit=dev --ignore-scripts --no-audit --no-fund
BUILD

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
