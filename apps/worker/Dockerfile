FROM node:26.13.1-bookworm-slim AS build
ENV HUSKY=0
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/ ./packages/
COPY apps/ ./apps/
COPY tsconfig*.json ./
RUN npm ci && npm run build
RUN rm -rf node_modules apps/*/node_modules packages/*/node_modules && npm ci --omit=dev --ignore-scripts --workspace=@intellidocqe/worker --workspace=@intellidocqe/application --workspace=@intellidocqe/artifact-storage --workspace=@intellidocqe/config --workspace=@intellidocqe/jobs --workspace=@intellidocqe/observability --workspace=@intellidocqe/pdf-engine --workspace=@intellidocqe/persistence --workspace=@intellidocqe/source-connectors

FROM node:26.13.1-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package*.json ./
COPY --from=build --chown=node:node /app/packages/application/package.json ./packages/application/package.json
COPY --from=build --chown=node:node /app/packages/application/dist ./packages/application/dist
COPY --from=build --chown=node:node /app/packages/artifact-storage/package.json ./packages/artifact-storage/package.json
COPY --from=build --chown=node:node /app/packages/artifact-storage/dist ./packages/artifact-storage/dist
COPY --from=build --chown=node:node /app/packages/config/package.json ./packages/config/package.json
COPY --from=build --chown=node:node /app/packages/config/dist ./packages/config/dist
COPY --from=build --chown=node:node /app/packages/jobs/package.json ./packages/jobs/package.json
COPY --from=build --chown=node:node /app/packages/jobs/dist ./packages/jobs/dist
COPY --from=build --chown=node:node /app/packages/observability/package.json ./packages/observability/package.json
COPY --from=build --chown=node:node /app/packages/observability/dist ./packages/observability/dist
COPY --from=build --chown=node:node /app/packages/pdf-engine/package.json ./packages/pdf-engine/package.json
COPY --from=build --chown=node:node /app/packages/pdf-engine/dist ./packages/pdf-engine/dist
COPY --from=build --chown=node:node /app/packages/persistence/package.json ./packages/persistence/package.json
COPY --from=build --chown=node:node /app/packages/persistence/dist ./packages/persistence/dist
COPY --from=build --chown=node:node /app/packages/source-connectors/package.json ./packages/source-connectors/package.json
COPY --from=build --chown=node:node /app/packages/source-connectors/dist ./packages/source-connectors/dist
COPY --from=build --chown=node:node /app/apps/worker/package.json ./apps/worker/package.json
COPY --from=build --chown=node:node /app/apps/worker/dist ./apps/worker/dist
USER node

CMD ["node", "apps/worker/dist/index.js"]
