# tallykeeper container. Data (the SQLite database) lives in the /data volume.
# The image ships a DB-IP Lite country database; TK_GEOIP_UPDATE=1 makes the
# server download a fresh one into /data each month.
FROM node:24-slim

ENV NODE_ENV=production \
    TK_DATA=/data \
    TK_HOST=0.0.0.0 \
    TK_PORT=4322 \
    TK_GEOIP=/app/geo/dbip-country-lite.mmdb \
    TK_GEOIP_UPDATE=1

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY bin ./bin
COPY lib ./lib
COPY public ./public
COPY LICENSE PRIVACY.md README.md ./
RUN node --disable-warning=ExperimentalWarning bin/tallykeeper geoip fetch \
      || echo "No GeoIP database: country lookup will be off."
RUN mkdir /data && chown node:node /data

# so that "docker compose exec tallykeeper tallykeeper …" works
RUN ln -s /app/bin/tallykeeper /usr/local/bin/tallykeeper

USER node
VOLUME /data
EXPOSE 4322
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.TK_PORT||4322)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["tallykeeper", "serve"]
