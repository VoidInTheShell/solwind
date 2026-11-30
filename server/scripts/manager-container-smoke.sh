#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Explicitly local Docker daemon, never a remote build context/builder.
export DOCKER_HOST=unix:///var/run/docker.sock
unset DOCKER_CONTEXT BUILDX_BUILDER
# Native artifact must have been compiled locally from the pinned source.
docker image inspect agent-wechat-onebot:native-artifact >/dev/null
DOCKER_BUILDKIT=1 docker build -f Dockerfile --target manager -t agent-wechat-onebot:manager ..
DOCKER_BUILDKIT=1 docker build -f Dockerfile --target manager-test -t agent-wechat-onebot:manager-test ..
docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --pids-limit 256 --memory 768m \
  --tmpfs /tmp:rw,noexec,nosuid,size=192m,mode=1777 agent-wechat-onebot:manager-test
DOCKER_BUILDKIT=1 docker build -f Dockerfile --target bundled-test -t agent-wechat-onebot:bundled-test ..
docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --pids-limit 256 --memory 768m \
  --tmpfs /tmp:rw,noexec,nosuid,size=192m,mode=1777 agent-wechat-onebot:bundled-test
