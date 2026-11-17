# Single image for the API (+ in-process history recorder and, in trade mode, the confirmation worker).
# Set RUN_WORKER=false / RUN_RECORDER=false to split them into separate services.
FROM oven/bun:1.4.4 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
# Backend checks are independent of the supplied React/Vite package.
RUN bun test && bunx tsc --noEmit -p .

FROM node:24-alpine AS frontend-build
WORKDIR /app
RUN npm install --global pnpm@11.25.0
COPY --from=build /app/node_modules ./node_modules
COPY src/client.ts ./src/client.ts
COPY src/chain/abis.ts ./src/chain/abis.ts
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./frontend/
RUN pnpm --dir frontend install --frozen-lockfile
COPY frontend ./frontend
RUN pnpm --dir frontend build

FROM oven/bun:1.4.4-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/src ./src
COPY --from=build /app/migrations ./migrations
COPY --from=build /app/scripts ./scripts
COPY --from=frontend-build /app/frontend/dist ./frontend/dist
COPY --from=build /app/tsconfig.json ./tsconfig.json
EXPOSE 8787
USER bun
CMD ["bun", "src/api/server.ts"]
