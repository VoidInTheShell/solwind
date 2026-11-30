# syntax=docker/dockerfile:1
# Build scripts require the local Docker socket; native source is compiled by Dockerfile.native.
FROM agent-wechat-onebot:native-artifact AS native-artifact
FROM node:24.22.1-bookworm-slim AS web-build
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM node:24.22.1-bookworm-slim AS runtime
WORKDIR /app/server
ENV NODE_ENV=production SOLWIND_DATA_DIR=/data
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && mkdir -p /data && chown node:node /data && chmod 0700 /data
COPY server/src/ ./src/
COPY web/src/lib/config-schema.ts /app/web/src/lib/config-schema.ts
COPY server/scripts/native-info.js ./scripts/native-info.js
COPY server/LICENSE ./LICENSE
USER node
STOPSIGNAL SIGTERM
CMD ["node", "src/index.ts"]

# Isolated fixtures only: no real WeChat service, credentials, or profiles.
FROM runtime AS test
COPY server/test/ ./test/
COPY server/scripts/ ./scripts/
# Source typechecking runs in CI with devDependencies and the repo parity inputs.
# This image intentionally proves production-dependency-only native TS execution.
CMD ["sh", "-c", "node --test --test-concurrency=1 test/*.test.ts && node scripts/runtime-smoke.js"]

# Native installation is independent of the frontend bundle for local cache reuse.
FROM runtime AS native-runtime
USER root
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates ffmpeg \
    && rm -rf /var/lib/apt/lists/*
COPY --from=native-artifact /usr/local/bin/wx /usr/local/bin/wx
COPY --from=native-artifact /usr/share/doc/agent-wechat-native/ /usr/share/doc/agent-wechat-native/
USER node

# Management is an explicit separate target; headless runtime stays compatible.
FROM runtime AS manager-base
COPY --from=web-build /web/dist/ /app/web/dist/
EXPOSE 5088
CMD ["node", "src/index.ts"]

# Default management image runs the locally compiled native client in the same container.
FROM native-runtime AS manager
LABEL io.agentwechat.native.source="https://github.com/thisnick/agent-wechat" \
      io.agentwechat.native.revision="807044926db334f38f09cffc280f6a72cd5d0a3a"
COPY --from=web-build /web/dist/ /app/web/dist/
EXPOSE 5088
CMD ["node", "src/index.ts"]

# Contract API fixtures do not launch a real client or contact WeChat.
FROM manager-base AS manager-test
COPY server/test/ ./test/
COPY server/scripts/ ./scripts/
CMD ["sh", "-c", "node --test --test-concurrency=1 test/*.test.ts && node scripts/runtime-smoke.js"]

# Real bundled daemon, no external network and no login/send requests.
FROM manager AS bundled-test
COPY server/scripts/ ./scripts/
COPY server/test/support/fake-agent-wechat/ ./test/support/fake-agent-wechat/
CMD ["node", "scripts/bundled-runtime-smoke.js"]
