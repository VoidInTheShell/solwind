#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export DOCKER_HOST=unix:///var/run/docker.sock
unset DOCKER_CONTEXT BUILDX_BUILDER
source_dir="${NATIVE_SOURCE_DIR:-../agent-wechat}"
expected=807044926db334f38f09cffc280f6a72cd5d0a3a
actual="$(git -C "$source_dir" rev-parse HEAD)"
if [[ "$actual" != "$expected" ]] || [[ -n "$(git -C "$source_dir" status --porcelain)" ]]; then
  printf '%s\n' 'Refusing an unverified native source revision or modified tracked sources.' >&2
  exit 1
fi
DOCKER_BUILDKIT=1 docker build --build-context "native-source=$source_dir" \
  --build-arg "NATIVE_SOURCE_REV=$actual" -f Dockerfile.native \
  -t agent-wechat-onebot:native-artifact .
