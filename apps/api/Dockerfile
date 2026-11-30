FROM node:26.13.1-bookworm-slim AS build
ENV HUSKY=0
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/ ./packages/
COPY apps/ ./apps/
COPY tsconfig*.json ./
RUN npm ci && npm run build
RUN rm -rf node_modules apps/*/node_modules packages/*/node_modules && npm ci --omit=dev --ignore-scripts --workspace=@intellidocqe/api --workspace=@intellidocqe/config --workspace=@intellidocqe/observability

FROM node:26.13.1-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package*.json ./
COPY --from=build --chown=node:node /app/packages/config/package.json ./packages/config/package.json
COPY --from=build --chown=node:node /app/packages/config/dist ./packages/config/dist
COPY --from=build --chown=node:node /app/packages/observability/package.json ./packages/observability/package.json
COPY --from=build --chown=node:node /app/packages/observability/dist ./packages/observability/dist
COPY --from=build --chown=node:node /app/apps/api/package.json ./apps/api/package.json
COPY --from=build --chown=node:node /app/apps/api/dist ./apps/api/dist
USER node
EXPOSE 3000
CMD ["node", "apps/api/dist/index.js"]
