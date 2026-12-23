# OpenQueue, packaged to run on a server (Render, a VPS, anything that runs Docker).
# There is nothing to npm install: the app has no dependencies.
FROM node:22-slim

# ffprobe lets OpenQueue read a video's length and shape so it can warn you before a network refuses it.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json server.js mcp.js ./
COPY lib ./lib
COPY public ./public
COPY docs ./docs
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

ENV OQ_HOSTED=1 \
    OQ_DATA=/data \
    NODE_ENV=production

EXPOSE 10000
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "server.js"]
