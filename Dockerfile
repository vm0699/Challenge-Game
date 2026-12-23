FROM node:22-alpine
WORKDIR /app
COPY package.json server.js store.js ./
COPY public ./public
RUN mkdir /data && chown node /data
ENV NODE_ENV=production DATA_DIR=/data
USER node
EXPOSE 4321
CMD ["node", "server.js"]
