ARG BUN_IMAGE=oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18
ARG QA_BASE_IMAGE=oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18
FROM ${BUN_IMAGE} AS bun-base
WORKDIR /app
COPY --chmod=0644 package.json bun.lock ./
FROM bun-base AS dependencies
RUN bun install --frozen-lockfile --ignore-scripts
FROM dependencies AS build
# 发布目录可能来自 umask 077 的构建机，运行容器以非 root 账号读取代码。
COPY --chmod=u=rwX,go=rX . .
RUN bun run build
FROM bun-base AS production-dependencies
RUN bun install --production --frozen-lockfile --ignore-scripts
FROM bun-base AS partner-dependencies
WORKDIR /app/machine
COPY --chmod=0644 machine/package.json machine/bun.lock ./
RUN bun install --production --frozen-lockfile --ignore-scripts
FROM bun-base AS runtime
ENV NODE_ENV=production
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=partner-dependencies /app/machine/node_modules ./machine/node_modules
COPY --from=build /app/machine/ ./machine/
COPY --from=build /app/player-kit/catalog-public.jwk ./player-kit/catalog-public.jwk
COPY --from=build /app/player-kit/packages/player/src ./player-kit/packages/player/src
COPY --from=build /app/player-kit/packages/player/runtime ./player-kit/packages/player/runtime
COPY --from=build /app/build ./build
COPY --from=build /app/src ./src
COPY --from=build /app/public ./public
COPY --from=build /app/data ./data
COPY --from=build /app/engines ./engines
COPY --from=build /app/scripts ./scripts
COPY --from=build /app/ops ./ops
COPY --from=build /app/package.json /app/tsconfig.json /app/accounts-server.ts /app/server.ts /app/resource-server.ts /app/blob-server.ts ./
USER bun
ENTRYPOINT []
CMD ["bun","accounts-server.ts"]
FROM ${QA_BASE_IMAGE} AS browser
USER root
RUN bun --version
RUN if ! command -v chromium >/dev/null; then apt-get update && apt-get install -y --no-install-recommends chromium fonts-noto-cjk && rm -rf /var/lib/apt/lists/*; fi
WORKDIR /opt/wvn
COPY --from=build /app ./
ENV HOME=/tmp/wvn-browser
USER 1000:1000
ENTRYPOINT []
CMD ["bun","ops/compose/browser-check.mjs"]
