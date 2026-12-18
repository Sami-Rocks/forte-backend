FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY test ./test
RUN npm run build && npm test
USER node
CMD ["node", "src/server.js"]
