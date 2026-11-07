# Single image for the API (+ in-process history recorder and, in trade mode, the confirmation worker).
# Set RUN_WORKER=false / RUN_RECORDER=false to split them into separate services.
FROM oven/bun:1.4.4 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
# Offline test suite + typecheck gate the image; the web client is built here.
RUN bun run web:build && bun test && bunx tsc --noEmit -p .

FROM oven/bun:1.4.4-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/src ./src
COPY --from=build /app/migrations ./migrations
COPY --from=build /app/scripts ./scripts
COPY --from=build /app/web/dist ./web/dist
COPY --from=build /app/tsconfig.json ./tsconfig.json
EXPOSE 8787
USER bun
CMD ["bun", "src/api/server.ts"]
