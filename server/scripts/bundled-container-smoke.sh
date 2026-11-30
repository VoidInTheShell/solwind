#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
bash server/scripts/build-native.sh
docker build -f server/Dockerfile --build-context native-bundle=.native-artifact --target bundled-test -t solwind:bundled-test .
docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --pids-limit 256 --memory 768m \
  --tmpfs /tmp:rw,noexec,nosuid,size=192m,mode=1777 solwind:bundled-test
