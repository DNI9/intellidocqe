FROM node:26.13.1-bookworm-slim AS build
ENV HUSKY=0
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/ ./packages/
COPY apps/ ./apps/
COPY tsconfig*.json ./
RUN npm ci && npm run build
RUN rm -rf node_modules apps/*/node_modules packages/*/node_modules && npm ci --omit=dev --ignore-scripts --workspace=@intellidocqe/api --workspace=@intellidocqe/config --workspace=@intellidocqe/observability --workspace=@intellidocqe/application --workspace=@intellidocqe/contracts --workspace=@intellidocqe/artifact-storage --workspace=@intellidocqe/source-connectors --workspace=@intellidocqe/persistence

FROM node:26.13.1-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package*.json ./
COPY --from=build --chown=node:node /app/packages/config/package.json ./packages/config/package.json
COPY --from=build --chown=node:node /app/packages/config/dist ./packages/config/dist
COPY --from=build --chown=node:node /app/packages/observability/package.json ./packages/observability/package.json
COPY --from=build --chown=node:node /app/packages/observability/dist ./packages/observability/dist
COPY --from=build --chown=node:node /app/packages/application/package.json ./packages/application/package.json
COPY --from=build --chown=node:node /app/packages/application/dist ./packages/application/dist
COPY --from=build --chown=node:node /app/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=build --chown=node:node /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build --chown=node:node /app/packages/artifact-storage/package.json ./packages/artifact-storage/package.json
COPY --from=build --chown=node:node /app/packages/artifact-storage/dist ./packages/artifact-storage/dist
COPY --from=build --chown=node:node /app/packages/source-connectors/package.json ./packages/source-connectors/package.json
COPY --from=build --chown=node:node /app/packages/source-connectors/dist ./packages/source-connectors/dist
COPY --from=build --chown=node:node /app/packages/persistence/package.json ./packages/persistence/package.json
COPY --from=build --chown=node:node /app/packages/persistence/dist ./packages/persistence/dist
COPY --from=build --chown=node:node /app/apps/api/package.json ./apps/api/package.json
COPY --from=build --chown=node:node /app/apps/api/dist ./apps/api/dist
USER node
EXPOSE 3000
CMD ["node", "apps/api/dist/index.js"]
