# eventkeeper container. Data (the SQLite database) lives in the /data volume.
# The image ships a DB-IP Lite country database; EK_GEOIP_UPDATE=1 makes the
# server download a fresh one into /data each month.
FROM node:24-slim

ENV NODE_ENV=production \
    EK_DATA=/data \
    EK_HOST=0.0.0.0 \
    EK_PORT=4322 \
    EK_GEOIP=/app/geo/dbip-country-lite.mmdb \
    EK_GEOIP_UPDATE=1

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY bin ./bin
COPY lib ./lib
COPY public ./public
COPY LICENSE PRIVACY.md README.md ./
RUN node --disable-warning=ExperimentalWarning bin/eventkeeper geoip fetch \
      || echo "No GeoIP database: country lookup will be off."
RUN mkdir /data && chown node:node /data

USER node
VOLUME /data
EXPOSE 4322
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:4322/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "bin/eventkeeper", "serve"]
