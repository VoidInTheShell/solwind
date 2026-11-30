#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
# Dockerfile fetches and verifies the exact public v3.2.1 commit.
docker buildx build -f server/Dockerfile.native --output type=local,dest=.native-artifact .
