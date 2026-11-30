#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Force the local Unix socket: builds must never run on a remote Docker builder.
export DOCKER_HOST=unix:///var/run/docker.sock
unset DOCKER_CONTEXT BUILDX_BUILDER
runtime_image=agent-wechat-onebot:local
test_image=agent-wechat-onebot:test
DOCKER_BUILDKIT=1 docker build -f Dockerfile --target runtime -t "$runtime_image" ..
DOCKER_BUILDKIT=1 docker build -f Dockerfile --target test -t "$test_image" ..
# No external network or accounts: fake native HTTP/SSE runs on container loopback.
docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --pids-limit 128 --memory 512m \
  --tmpfs /tmp:rw,noexec,nosuid,size=128m,mode=1777 "$test_image"
docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges "$runtime_image" node --check src/index.ts
