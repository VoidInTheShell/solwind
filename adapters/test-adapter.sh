#!/usr/bin/env bash
# Usage: bash adapters/test-adapter.sh hermes|astrbot|maibot FRAMEWORK_DIR VENV_DIR
# FRAMEWORK_DIR must be a disposable checkout at the CI-pinned upstream commit.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
name=$1
framework=$(cd "$2" && pwd)
venv=$3
case "$name" in
  hermes) plugin=wechat_onebot; destination=plugins/platforms/$plugin; tests=$destination/test_adapter.py ;;
  astrbot) plugin=astrbot_plugin_wechat_onebot; destination=plugins/$plugin; tests=$destination/tests ;;
  maibot) plugin=wechat_adapter; destination=plugins/$plugin; tests=$destination/tests ;;
  *) echo 'Expected hermes, astrbot or maibot' >&2; exit 2 ;;
esac
uv venv --python "${ADAPTER_PYTHON:-3.12}" "$venv"
python="$venv/bin/python"
cd "$framework"
# Running here preserves upstream tool.uv overrides (notably Hermes Pillow).
uv pip install --python "$python" -e . pytest==9.1.1 pytest-asyncio==1.4.0
# Only index dependencies: the client ships inside the plugin.
uv pip install --python "$python" -r "$root/adapters/$name/$plugin/requirements.txt"
mkdir -p "$destination"
cp -R "$root/adapters/$name/$plugin/." "$destination/"
export HERMES_HOME="$venv/hermes-home"
"$python" -m pytest -q -o asyncio_mode=auto -o asyncio_default_fixture_loop_scope=function \
  --confcutdir="$destination" "$tests"
if [ "$name" = hermes ]; then
  "$venv/bin/hermes" plugins validate "$framework/$destination" --json
  "$venv/bin/hermes" plugins doctor "$framework/$destination" --ci
fi
