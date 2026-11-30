#!/usr/bin/env bash
set -euo pipefail
# Compatibility for the existing npm alias; all images now use solwind names.
exec bash "$(dirname "$0")/bundled-container-smoke.sh"
