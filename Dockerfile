FROM node:22-alpine
WORKDIR /app
COPY server.js seed.js package.json ./
COPY lib ./lib
COPY public ./public
COPY scripts ./scripts
ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data \
    SECURE_COOKIES=1 \
    TRUST_PROXY=1 \
    SEED_DEMO=0
VOLUME /data
EXPOSE 8080
CMD ["node", "--no-warnings", "server.js"]
