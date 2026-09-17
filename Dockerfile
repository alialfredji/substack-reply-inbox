FROM node:24-bookworm-slim

ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY . .
RUN npm run build \
    && mkdir -p /data /backups \
    && chown -R node:node /app /data /backups

ENV NODE_ENV=production
USER node
EXPOSE 8781

CMD ["node", "node_modules/tsx/dist/cli.mjs", "server.ts"]
