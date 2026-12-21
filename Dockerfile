# Single image for the API (+ in-process history recorder and, in trade mode, the confirmation worker).
# Set RUN_WORKER=false / RUN_RECORDER=false to split them into separate services.
FROM --platform=$BUILDPLATFORM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS build
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
RUN bun --no-env-file install --frozen-lockfile --ignore-scripts
COPY . .
# Test and compile on the builder's architecture; PGlite WASM can time out under emulation.
RUN bun --no-env-file test && bun --no-env-file run typecheck

FROM --platform=$BUILDPLATFORM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS frontend-build
WORKDIR /app
# Install pnpm@11.25.0 from its SHA-256-verified npm registry tarball.
RUN node --input-type=module -e "import { writeFileSync } from 'node:fs'; const r = await fetch('https://registry.npmjs.org/pnpm/-/pnpm-11.25.0.tgz'); if (!r.ok) throw new Error('HTTP ' + r.status); writeFileSync('/tmp/pnpm.tgz', Buffer.from(await r.arrayBuffer()));" \
    && echo '33dd0748f27e7916c4f1c8b6943461983e3453b06bbda6312a6280130b4881e5  /tmp/pnpm.tgz' | sha256sum -c - \
    && npm install --global --ignore-scripts --offline --no-audit --no-fund /tmp/pnpm.tgz \
    && rm -f /tmp/pnpm.tgz
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/src ./src
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./frontend/
RUN pnpm --dir frontend install --frozen-lockfile --ignore-scripts
COPY frontend ./frontend
RUN pnpm --dir frontend build

FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643
WORKDIR /app
ENV NODE_ENV=production
COPY --chmod=0644 package.json bun.lock bunfig.toml ./
RUN bun --no-env-file install --frozen-lockfile --production --ignore-scripts
ARG KERB_COMMIT
RUN case "$KERB_COMMIT" in *[!0-9a-f]*|'') exit 1;; esac \
    && [ "${#KERB_COMMIT}" -eq 40 ] \
    && printf '%s\n' "$KERB_COMMIT" > .release-commit \
    && date -u +%Y-%m-%dT%H:%M:%SZ > .release-built-at
LABEL org.opencontainers.image.revision=$KERB_COMMIT

# Keep runtime files root-owned but readable by bun, even when the archive was unpacked with umask 077.
COPY --from=build --chmod=u=rwX,go=rX /app/src ./src
COPY --from=build --chmod=u=rwX,go=rX /app/migrations ./migrations
COPY --from=build --chmod=u=rwX,go=rX /app/scripts ./scripts
COPY --from=frontend-build --chmod=u=rwX,go=rX /app/frontend/dist ./frontend/dist
COPY --from=build --chmod=u=rwX,go=rX /app/tsconfig.json ./tsconfig.json
EXPOSE 8787
USER bun
CMD ["bun", "--no-env-file", "src/api/server.ts"]
