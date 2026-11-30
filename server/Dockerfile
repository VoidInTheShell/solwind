# syntax=docker/dockerfile:1
# All builds use the repository root as context. Native compilation is separate.
FROM scratch AS native-artifact
COPY --from=native-bundle / /

FROM node:24.22.3-bookworm-slim AS web-build
# web/src/lib/types.ts re-exports the panel DTO types from server/src/contract (type-only).
WORKDIR /repo/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY server/src/contract/ /repo/server/src/contract/
COPY web/ ./
RUN npm run build

# Explicit AMR-NB support; do not depend on distro ffmpeg codec selection. agent-wechat's
# video sends also need ffprobe and libx264 + aac (see media_video.rs in v3.2.1); libx264 makes
# this ffmpeg binary GPLv3 (--enable-gpl --enable-version3). It runs as a separate process.
FROM debian:bookworm-slim AS ffmpeg-build
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential pkg-config curl ca-certificates xz-utils nasm \
    libmp3lame-dev libopus-dev libopencore-amrnb-dev libx264-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /build
RUN curl -fsSLo ffmpeg.tar.xz https://ffmpeg.org/releases/ffmpeg-7.1.3.tar.xz \
    && tar -xf ffmpeg.tar.xz --strip-components=1 \
    && ./configure --prefix=/opt/ffmpeg --disable-debug --disable-doc \
       --disable-ffplay --enable-gpl --enable-version3 \
       --enable-libmp3lame --enable-libopus --enable-libopencore-amrnb --enable-libx264 \
    && make -j2 && make install \
    && install -Dm644 COPYING.GPLv3 /opt/ffmpeg/share/doc/COPYING.GPLv3 \
    && install -Dm644 ffmpeg.tar.xz /opt/ffmpeg/share/doc/ffmpeg-7.1.3.tar.xz

FROM node:24.22.3-bookworm-slim AS runtime
WORKDIR /app/server
ENV NODE_ENV=production SOLWIND_DATA_DIR=/data SOLWIND_BIND=0.0.0.0 SOLWIND_PORT=5088
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates libmp3lame0 libopus0 libopencore-amrnb0 libx264-164 \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o node -g node -m 0700 /data
COPY --from=ffmpeg-build /opt/ffmpeg/ /opt/ffmpeg/
ENV PATH=/opt/ffmpeg/bin:$PATH
RUN ffmpeg -hide_banner -encoders > /tmp/encoders \
    && command -v ffprobe >/dev/null \
    && for codec in pcm_s16le libmp3lame libopus libopencore_amrnb libx264 aac; do \
         grep -Eq "[[:space:]]$codec[[:space:]]" /tmp/encoders || exit 1; done \
    && rm /tmp/encoders
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY server/src/ ./src/
COPY server/deploy/ ./deploy/
COPY server/LICENSE ./LICENSE
COPY web/src/lib/config-schema.ts /app/web/src/lib/config-schema.ts
COPY --from=web-build /repo/web/dist/ /app/web/dist/
USER node
EXPOSE 5088
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node deploy/healthcheck.js
CMD ["node", "deploy/entry.js"]

FROM runtime AS headless
CMD ["node", "deploy/entry.js", "--headless"]

# Production dependencies only, fake upstream and no external network.
FROM headless AS test
COPY server/test/ ./test/
# Tests import helpers under scripts/ (e.g. scripts/e2e-real), not just the smoke scripts.
COPY server/scripts/ ./scripts/
CMD ["sh", "-c", "node --test --test-concurrency=1 test/*.test.ts && node scripts/runtime-smoke.js"]

FROM runtime AS managed-base
COPY --from=native-artifact /usr/local/bin/wx /usr/local/bin/wx
COPY --from=native-artifact /usr/share/doc/agent-wechat-native/ /usr/share/doc/agent-wechat-native/
LABEL io.solwind.native.revision="807044926db334f38f09cffc280f6a72cd5d0a3a"

# Run with --network none; real daemon packaging, never login/send.
FROM managed-base AS bundled-test
COPY server/scripts/*smoke* ./scripts/
CMD ["node", "scripts/bundled-runtime-smoke.js"]

# The final/default target bundles wx.
FROM managed-base AS managed
