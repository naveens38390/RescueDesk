FROM node:24-slim
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY web ./web
COPY config ./config
ENV NODE_ENV=production PORT=3000 DB_PATH=/data/rescuedesk.db
# run as an unprivileged user; /data must be writable by it
RUN mkdir -p /data /app/data && chown node:node /data /app/data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=60s --timeout=10s CMD node -e "fetch('http://localhost:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]
