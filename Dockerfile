FROM node:24-alpine
WORKDIR /app
ENV HOST=0.0.0.0 PORT=3000 DB_PATH=/data/projects.sqlite SECURE_COOKIES=1
COPY package.json server.js ./
COPY public ./public
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
CMD ["node", "server.js"]
