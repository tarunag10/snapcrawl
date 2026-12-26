# Only Chromium headless shell, not all Playwright browsers.
FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS build
WORKDIR /opt/snapcrawl
COPY package.json package-lock.json ./
RUN npm ci --no-audit && npm audit --audit-level=low
COPY esbuild.config.mjs ./
COPY lib ./lib
COPY scripts ./scripts
COPY templates ./templates
RUN npm run build && npm prune --omit=dev --no-audit

FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
ENV NODE_ENV=production PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    SNAPCRAWL_CONTAINER=1 HOME=/tmp
WORKDIR /opt/snapcrawl
COPY --from=build /opt/snapcrawl/package*.json ./
COPY --from=build /opt/snapcrawl/node_modules ./node_modules
COPY --from=build /opt/snapcrawl/dist ./dist
COPY --from=build /opt/snapcrawl/templates ./templates
COPY tests/vps-integration.test.js ./tests/
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && ./node_modules/.bin/playwright install --with-deps --only-shell chromium \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /work && chown node:node /work \
    && chmod -R a+rX /ms-playwright
COPY deploy/entrypoint.sh /usr/local/bin/snapcrawl-entrypoint
RUN chmod 755 /usr/local/bin/snapcrawl-entrypoint
USER node
WORKDIR /work
ENTRYPOINT ["/usr/local/bin/snapcrawl-entrypoint"]
CMD ["--help"]
