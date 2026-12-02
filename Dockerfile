FROM node:22-bookworm-slim
WORKDIR /app
COPY package*.json ./
# Match the npm version used to generate the lockfile with scoped overrides.
RUN npm install --global npm@11.20.0 && npm ci
COPY --chown=node:node . .
USER node
CMD ["node", "src/server.js"]
