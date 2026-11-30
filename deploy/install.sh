#!/usr/bin/env bash
# SolWind 一键安装与升级脚本（Linux amd64 / arm64）
# 用法：
#   curl -fsSL https://github.com/VoidInTheShell/solwind/releases/latest/download/install.sh | bash
#   curl -fsSL https://github.com/VoidInTheShell/solwind/releases/latest/download/install.sh | bash -s -- [options]
set -euo pipefail

REPO="VoidInTheShell/solwind"
# Stamped with the release version (e.g. 0.1.0) during CI release packaging.
SCRIPT_RELEASE_VERSION=""
RELEASE_BASE_URL="${SOLWIND_RELEASE_BASE_URL:-https://github.com/${REPO}/releases}"
API_BASE_URL="${SOLWIND_API_BASE_URL:-https://api.github.com/repos/${REPO}}"
HEALTH_TIMEOUT="${SOLWIND_HEALTH_TIMEOUT:-120}"

INSTALL_DIR=""
REQ_VERSION=""
REQ_PORT=""
PORT_EXPLICIT=0
HEADLESS=0
PUBLIC=0
PUBLIC_URL=""
INSTALL_DOCKER=0
UNINSTALL=0
PURGE=0
ASSUME_YES=0
UPSTREAM_URL=""
UPSTREAM_ACCOUNT=""
UPSTREAM_TOKEN=""
UPSTREAM_TOKEN_FILE=""

DOCKER_CMD=()
TMP_DIR=""

cleanup() {
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

info() {
  printf '[solwind] %s\n' "$*"
}

warn() {
  printf '[solwind] 警告：%s\n' "$*" >&2
}

die() {
  printf '[solwind] 错误：%s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
SolWind 一键安装 / 升级脚本

用法：
  install.sh [options]

选项：
  --dir <path>                 安装目录（root 默认 /opt/solwind，否则 ~/solwind）
  --version <ver>              目标版本（默认脚本所属版本或 latest；支持 0.1.0、dev、latest）
  --port <port>                管理面板与媒体代理端口（默认 5088）
  --public                     将面板绑定到 0.0.0.0（默认 127.0.0.1；明文 HTTP，公网暴露前须加 TLS 反代）
  --public-url <url>           首次初始化时写入的外部访问地址（支持 http://IP:端口 或反代 https://域名）
  --headless                   使用 headless 镜像（连接外部已有 agent-wechat daemon）
  --upstream-url <url>         外部 agent-wechat 地址（配合 --headless）
  --upstream-account <id>      外部 agent-wechat 账号 ID（配合 --headless，默认 default）
  --upstream-token <token>     外部 agent-wechat 令牌值（配合 --headless）
  --upstream-token-file <path> 宿主机私有令牌文件路径（配合 --headless）
  --install-docker             缺少 Docker 时通过 https://get.docker.com 自动安装（需显式开启）
  --uninstall                  停止并移除容器（保留数据卷与 .env）
  --purge                      停止容器并永久删除数据卷与配置（需确认或加 --yes）
  -y, --yes                    非交互模式（接受默认值 / 跳过确认提示）
  -h, --help                   显示帮助信息

环境变量覆盖：
  SOLWIND_IMAGE                指定本地或自定义镜像引用（设置后跳过 docker compose pull）
  SOLWIND_NETWORK              共享 Docker 网络名（默认 solwind）
  COMPOSE_PROJECT_NAME         Docker Compose 项目名
EOF
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --dir)
        [[ $# -ge 2 ]] || die "--dir 需要指定路径"
        INSTALL_DIR="$2"
        shift 2
        ;;
      --dir=*)
        INSTALL_DIR="${1#*=}"
        shift
        ;;
      --version)
        [[ $# -ge 2 ]] || die "--version 需要指定版本号"
        REQ_VERSION="$2"
        shift 2
        ;;
      --version=*)
        REQ_VERSION="${1#*=}"
        shift
        ;;
      --port)
        [[ $# -ge 2 ]] || die "--port 需要指定端口号"
        REQ_PORT="$2"
        PORT_EXPLICIT=1
        shift 2
        ;;
      --port=*)
        REQ_PORT="${1#*=}"
        PORT_EXPLICIT=1
        shift
        ;;
      --public)
        PUBLIC=1
        shift
        ;;
      --public-url)
        [[ $# -ge 2 ]] || die "--public-url 需要指定 URL"
        PUBLIC_URL="$2"
        shift 2
        ;;
      --public-url=*)
        PUBLIC_URL="${1#*=}"
        shift
        ;;
      --headless)
        HEADLESS=1
        shift
        ;;
      --upstream-url)
        [[ $# -ge 2 ]] || die "--upstream-url 需要指定 URL"
        UPSTREAM_URL="$2"
        shift 2
        ;;
      --upstream-url=*)
        UPSTREAM_URL="${1#*=}"
        shift
        ;;
      --upstream-account)
        [[ $# -ge 2 ]] || die "--upstream-account 需要指定账号 ID"
        UPSTREAM_ACCOUNT="$2"
        shift 2
        ;;
      --upstream-account=*)
        UPSTREAM_ACCOUNT="${1#*=}"
        shift
        ;;
      --upstream-token)
        [[ $# -ge 2 ]] || die "--upstream-token 需要指定令牌值"
        UPSTREAM_TOKEN="$2"
        shift 2
        ;;
      --upstream-token=*)
        UPSTREAM_TOKEN="${1#*=}"
        shift
        ;;
      --upstream-token-file)
        [[ $# -ge 2 ]] || die "--upstream-token-file 需要指定文件路径"
        UPSTREAM_TOKEN_FILE="$2"
        shift 2
        ;;
      --upstream-token-file=*)
        UPSTREAM_TOKEN_FILE="${1#*=}"
        shift
        ;;
      --install-docker)
        INSTALL_DOCKER=1
        shift
        ;;
      --uninstall)
        UNINSTALL=1
        shift
        ;;
      --purge)
        PURGE=1
        shift
        ;;
      -y|--yes)
        ASSUME_YES=1
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        die "未知参数：$1（使用 --help 查看用法）"
        ;;
    esac
  done

  if [[ "$UNINSTALL" -eq 1 && "$PURGE" -eq 1 ]]; then
    die "--uninstall 与 --purge 不能同时使用"
  fi

  if [[ -z "$INSTALL_DIR" ]]; then
    if [[ "$(id -u)" -eq 0 ]]; then
      INSTALL_DIR="/opt/solwind"
    else
      INSTALL_DIR="${HOME}/solwind"
    fi
  fi

  if [[ -n "$REQ_VERSION" ]] && ! [[ "$REQ_VERSION" =~ ^[A-Za-z0-9._-]+$ ]]; then
    die "版本号格式无效：${REQ_VERSION}"
  fi

  if [[ "$PORT_EXPLICIT" -eq 1 ]]; then
    if ! [[ "$REQ_PORT" =~ ^[0-9]+$ ]] || (( REQ_PORT < 1 || REQ_PORT > 65535 )); then
      die "端口号无效：${REQ_PORT}（需为 1-65535）"
    fi
  else
    REQ_PORT="5088"
  fi
}

check_platform() {
  local os arch
  os="$(uname -s)"
  arch="$(uname -m)"

  if [[ "$os" != "Linux" ]]; then
    die "不支持的操作系统：${os}。一键部署仅支持 Linux（amd64 / arm64）。"
  fi

  case "$arch" in
    x86_64|amd64)
      ;;
    aarch64|arm64)
      info "检测到 Linux arm64（arm64 镜像仅在 CI 完成构建与冒烟测试）。"
      ;;
    *)
      die "不支持的 CPU 架构：${arch}。容器镜像仅支持 linux/amd64 与 linux/arm64。"
      ;;
  esac
}

require_tools() {
  command -v curl >/dev/null 2>&1 || die "未找到 curl，请先安装。"
  if ! command -v sha256sum >/dev/null 2>&1 && ! command -v shasum >/dev/null 2>&1; then
    die "未找到 sha256sum（或 shasum），无法校验文件摘要。"
  fi
}

detect_docker_cmd() {
  if ! command -v docker >/dev/null 2>&1; then
    return 1
  fi
  if docker info >/dev/null 2>&1; then
    DOCKER_CMD=(docker)
    return 0
  fi
  if [[ "$(id -u)" -ne 0 ]] && command -v sudo >/dev/null 2>&1 && sudo -n docker info >/dev/null 2>&1; then
    DOCKER_CMD=(sudo -n docker)
    return 0
  fi
  return 2
}

check_compose_v2() {
  local raw ver major minor
  if ! raw="$("${DOCKER_CMD[@]}" compose version --short 2>/dev/null)"; then
    return 1
  fi
  ver="${raw#v}"
  if [[ "$ver" =~ ^([0-9]+)\.([0-9]+) ]]; then
    major="${BASH_REMATCH[1]}"
    minor="${BASH_REMATCH[2]}"
    if (( major > 2 || (major == 2 && minor >= 17) )); then
      return 0
    fi
    warn "当前 Docker Compose 版本为 ${raw}，至少需要 2.17。"
    return 1
  fi
  warn "无法解析 Docker Compose 版本：${raw}"
  return 1
}

print_docker_install_help() {
  cat >&2 <<'EOF'

运行 SolWind 需要 Docker Engine 与 Docker Compose v2（>= 2.17）。
请按官方文档安装 Docker Engine：
  https://docs.docker.com/engine/install/

如需由脚本通过 https://get.docker.com 自动安装，请追加 --install-docker：
  curl -fsSL https://github.com/VoidInTheShell/solwind/releases/latest/download/install.sh | bash -s -- --install-docker
EOF
}

ensure_docker() {
  local rc=0
  detect_docker_cmd || rc=$?

  if [[ "$rc" -eq 2 ]]; then
    die "已安装 Docker，但无法连接 daemon 或权限不足。请启动 docker 服务、将当前用户加入 docker 组，或使用 sudo 重新运行。"
  fi

  if [[ "$rc" -eq 0 ]] && check_compose_v2; then
    return 0
  fi

  if [[ "$INSTALL_DOCKER" -ne 1 ]]; then
    if [[ "$rc" -eq 1 ]]; then
      warn "未检测到 Docker Engine。"
    else
      warn "未检测到 Docker Compose v2（>= 2.17）。"
    fi
    print_docker_install_help
    exit 1
  fi

  info "正在通过 https://get.docker.com 安装 Docker Engine（--install-docker）..."
  if [[ "$(id -u)" -eq 0 ]]; then
    curl -fsSL https://get.docker.com | sh
  elif command -v sudo >/dev/null 2>&1; then
    curl -fsSL https://get.docker.com | sudo sh
  else
    die "--install-docker 需要 root 权限或 sudo。"
  fi

  if command -v systemctl >/dev/null 2>&1; then
    if [[ "$(id -u)" -eq 0 ]]; then
      systemctl enable --now docker >/dev/null 2>&1 || true
    elif command -v sudo >/dev/null 2>&1; then
      sudo systemctl enable --now docker >/dev/null 2>&1 || true
    fi
  fi

  rc=0
  detect_docker_cmd || rc=$?
  if [[ "$rc" -ne 0 ]] || ! check_compose_v2; then
    die "安装完成后仍无法使用 Docker Engine / Compose v2（>= 2.17），请确认 docker 服务已启动且当前用户有访问权限。"
  fi
}

detect_primary_ipv4() {
  local ip=""
  if command -v ip >/dev/null 2>&1; then
    ip="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i=1; i<=NF; i++) if ($i=="src" && (i+1)<=NF) { print $(i+1); exit }}' || true)"
  fi
  if [[ -z "$ip" ]] && command -v hostname >/dev/null 2>&1; then
    ip="$(hostname -I 2>/dev/null | awk '{for (i=1; i<=NF; i++) if ($i ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ && $i !~ /^127\./) { print $i; exit }}' || true)"
  fi
  printf '%s' "$ip"
}

run_compose() {
  local env_args=()
  if [[ -n "${SOLWIND_IMAGE:-}" ]]; then
    env_args+=("SOLWIND_IMAGE=${SOLWIND_IMAGE}")
  fi
  if [[ -n "${COMPOSE_PROJECT_NAME:-}" ]]; then
    env_args+=("COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME}")
  fi

  (
    cd "$INSTALL_DIR"
    if [[ "${DOCKER_CMD[0]}" == "sudo" ]]; then
      if [[ "${#env_args[@]}" -gt 0 ]]; then
        sudo -n env "${env_args[@]}" docker compose "$@"
      else
        sudo -n docker compose "$@"
      fi
    else
      "${DOCKER_CMD[@]}" compose "$@"
    fi
  )
}

read_env_value() {
  local file="$1" key="$2" line
  [[ -f "$file" ]] || return 0
  line="$(grep -E "^${key}=" "$file" | tail -n 1 || true)"
  if [[ -n "$line" ]]; then
    printf '%s' "${line#*=}"
  fi
}

update_env_version() {
  local file="$1" new_ver="$2" tmp
  tmp="$(mktemp "${INSTALL_DIR}/.env.tmp.XXXXXX")"
  chmod 600 "$tmp"
  if grep -qE '^SOLWIND_VERSION=' "$file"; then
    awk -v ver="$new_ver" 'BEGIN{FS=OFS="="} $1=="SOLWIND_VERSION"{$0="SOLWIND_VERSION=" ver} {print}' "$file" > "$tmp"
  else
    cat "$file" > "$tmp"
    printf '\nSOLWIND_VERSION=%s\n' "$new_ver" >> "$tmp"
  fi
  chmod 600 "$tmp"
  mv "$tmp" "$file"
}

prompt_tty() {
  local prompt="$1" var_name="$2" secret="${3:-0}" val=""
  if [[ ! -r /dev/tty ]]; then
    die "需要交互输入，但 /dev/tty 不可用。请通过命令行参数传入或使用 --yes。"
  fi
  if [[ "$secret" -eq 1 ]]; then
    printf '%s' "$prompt" >/dev/tty
    IFS= read -r -s val </dev/tty
    printf '\n' >/dev/tty
  else
    printf '%s' "$prompt" >/dev/tty
    IFS= read -r val </dev/tty
  fi
  printf -v "$var_name" '%s' "$val"
}

handle_uninstall() {
  if [[ ! -f "${INSTALL_DIR}/compose.yaml" ]]; then
    die "在 ${INSTALL_DIR} 中未找到 compose.yaml。"
  fi
  info "正在停止并移除 ${INSTALL_DIR} 的 SolWind 容器（保留数据卷）..."
  run_compose down
  info "容器已移除，数据卷（solwind-data）与 ${INSTALL_DIR} 中的配置均已保留。"
}

handle_purge() {
  if [[ ! -f "${INSTALL_DIR}/compose.yaml" ]]; then
    die "在 ${INSTALL_DIR} 中未找到 compose.yaml。"
  fi

  warn "此操作将停止 SolWind 并永久删除数据卷（微信会话、SQLite 数据库、配置、面板密码）及 ${INSTALL_DIR} 中的部署文件。"
  if [[ "$ASSUME_YES" -ne 1 ]]; then
    local answer=""
    prompt_tty '输入 "purge" 确认永久删除: ' answer 0
    if [[ "$answer" != "purge" ]]; then
      die "已取消删除。"
    fi
  fi

  info "正在移除容器、网络与数据卷..."
  run_compose down -v --remove-orphans
  rm -f "${INSTALL_DIR}/compose.yaml" "${INSTALL_DIR}/.env" "${INSTALL_DIR}/compose.override.yaml" "${INSTALL_DIR}/upstream-token"
  rmdir "$INSTALL_DIR" 2>/dev/null || true
  info "SolWind 及其数据卷已彻底清除。"
}

normalize_version() {
  local raw="$1"
  if [[ "$raw" =~ ^v([0-9]+\.[0-9]+\.[0-9]+.*)$ ]]; then
    printf '%s' "${BASH_REMATCH[1]}"
  else
    printf '%s' "$raw"
  fi
}

resolve_latest_release_tag() {
  local effective=""
  effective="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "${RELEASE_BASE_URL}/latest" 2>/dev/null || true)"
  if [[ "$effective" =~ /tag/(v[0-9]+\.[0-9]+\.[0-9]+[^/?#]*)$ ]]; then
    printf '%s' "${BASH_REMATCH[1]}"
  fi
}

resolve_latest_prerelease_tag() {
  local json="" tag=""
  json="$(curl -fsSL -H 'Accept: application/vnd.github+json' "${API_BASE_URL}/releases?per_page=20" 2>/dev/null || true)"
  [[ -n "$json" ]] || return 0
  if command -v jq >/dev/null 2>&1; then
    tag="$(printf '%s' "$json" | jq -r '[.[] | select(.prerelease == true)][0].tag_name // empty' 2>/dev/null || true)"
  elif command -v python3 >/dev/null 2>&1; then
    tag="$(printf '%s' "$json" | python3 -c 'import json,sys; rs=json.load(sys.stdin); print(next((r["tag_name"] for r in rs if r.get("prerelease")), ""))' 2>/dev/null || true)"
  fi
  printf '%s' "$tag"
}

verify_sha256() {
  local sums_file="$1" target_name="$2" work_dir="$3" expected="" actual=""
  expected="$(awk -v f="$target_name" '$2 == f || $2 == ("*" f) || $2 == ("./" f) { print $1; exit }' "$sums_file")"
  if [[ -z "$expected" ]]; then
    die "SHA256SUMS 中未找到 ${target_name} 的校验项。"
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(cd "$work_dir" && sha256sum "$target_name" | awk '{print $1}')"
  else
    actual="$(cd "$work_dir" && shasum -a 256 "$target_name" | awk '{print $1}')"
  fi
  if [[ "$actual" != "$expected" ]]; then
    die "${target_name} 校验失败（期望 ${expected}，实际 ${actual}）。"
  fi
}

download_verified_compose() {
  local download_base="$1" dest_file="$2"
  TMP_DIR="$(mktemp -d)"

  info "正在从 ${download_base} 下载 compose.yaml 与 SHA256SUMS..."
  curl -fsSL -o "${TMP_DIR}/compose.yaml" "${download_base}/compose.yaml" \
    || die "下载失败：${download_base}/compose.yaml"
  curl -fsSL -o "${TMP_DIR}/SHA256SUMS" "${download_base}/SHA256SUMS" \
    || die "下载失败：${download_base}/SHA256SUMS"

  verify_sha256 "${TMP_DIR}/SHA256SUMS" "compose.yaml" "$TMP_DIR"
  info "compose.yaml 校验通过（SHA256SUMS）。"

  install -m 0644 "${TMP_DIR}/compose.yaml" "$dest_file"
}

prepare_public_url() {
  local port="$1"
  if [[ "$PUBLIC" -eq 1 && -z "$PUBLIC_URL" ]]; then
    local detected_ip=""
    detected_ip="$(detect_primary_ipv4)"
    if [[ -n "$detected_ip" ]]; then
      PUBLIC_URL="http://${detected_ip}:${port}"
      info "已自动检测本机 IPv4，默认公共访问地址：${PUBLIC_URL}"
    elif [[ "$ASSUME_YES" -eq 1 ]]; then
      die "无法自动检测本机 IPv4；使用 --public --yes 时请通过 --public-url <url> 指定外部访问地址（如 http://<服务器IP>:${port} 或 https://solwind.example.com）。"
    else
      prompt_tty "未检测到本机 IPv4，请输入外部访问地址（如 http://<服务器IP>:${port} 或 https://solwind.example.com）: " PUBLIC_URL 0
      [[ -n "$PUBLIC_URL" ]] || die "外部访问地址不能为空。"
    fi
  fi
}

prepare_headless_inputs() {
  if [[ -z "$UPSTREAM_URL" ]]; then
    if [[ "$ASSUME_YES" -eq 1 ]]; then
      die "使用 --headless --yes 时必须指定 --upstream-url <url>。"
    fi
    info "headless 模式连接外部已有 agent-wechat daemon。"
    info "注意：容器内 127.0.0.1 指向容器自身；非回环地址必须使用 https://。"
    prompt_tty "外部 agent-wechat 地址（例如 https://daemon:6174）: " UPSTREAM_URL 0
  fi
  [[ -n "$UPSTREAM_URL" ]] || die "外部 agent-wechat 地址不能为空。"

  if [[ -z "$UPSTREAM_ACCOUNT" ]]; then
    if [[ "$ASSUME_YES" -eq 1 ]]; then
      UPSTREAM_ACCOUNT="default"
    else
      prompt_tty "外部 agent-wechat 账号 ID [default]: " UPSTREAM_ACCOUNT 0
      UPSTREAM_ACCOUNT="${UPSTREAM_ACCOUNT:-default}"
    fi
  fi

  if [[ -n "$UPSTREAM_TOKEN_FILE" ]]; then
    [[ -f "$UPSTREAM_TOKEN_FILE" ]] || die "未找到令牌文件：${UPSTREAM_TOKEN_FILE}"
    UPSTREAM_TOKEN_FILE="$(cd "$(dirname "$UPSTREAM_TOKEN_FILE")" && pwd)/$(basename "$UPSTREAM_TOKEN_FILE")"
  else
    if [[ -z "$UPSTREAM_TOKEN" ]]; then
      if [[ "$ASSUME_YES" -eq 1 ]]; then
        die "使用 --headless --yes 时必须指定 --upstream-token-file <path> 或 --upstream-token <token>。"
      fi
      prompt_tty "外部 agent-wechat 令牌（不回显）: " UPSTREAM_TOKEN 1
    fi
    [[ -n "$UPSTREAM_TOKEN" ]] || die "外部 agent-wechat 令牌不能为空。"
  fi
}

write_headless_files() {
  local token_path=""
  if [[ -n "$UPSTREAM_TOKEN_FILE" ]]; then
    token_path="$UPSTREAM_TOKEN_FILE"
  else
    token_path="${INSTALL_DIR}/upstream-token"
    (
      umask 077
      printf '%s\n' "$UPSTREAM_TOKEN" > "$token_path"
    )
    chmod 600 "$token_path"
    if [[ "$(id -u)" -eq 0 ]]; then
      chown 1000:1000 "$token_path"
    elif [[ "$(id -u)" -ne 1000 ]]; then
      warn "令牌文件 ${token_path} 归属 UID $(id -u)，容器以 UID 1000 运行，请确保容器有读取权限。"
    fi
  fi

  UPSTREAM_TOKEN_PATH_RESOLVED="$token_path"

  if [[ ! -f "${INSTALL_DIR}/compose.override.yaml" ]]; then
    cat > "${INSTALL_DIR}/compose.override.yaml" <<'EOF'
# Generated by SolWind installer for headless mode.
services:
  solwind:
    secrets:
      - upstream-token

secrets:
  upstream-token:
    file: ${UPSTREAM_TOKEN_PATH:-./upstream-token}
EOF
    chmod 644 "${INSTALL_DIR}/compose.override.yaml"
  fi
}

wait_for_healthy() {
  local cid="" deadline status health state_info
  cid="$(run_compose ps -q solwind | head -n 1 || true)"
  if [[ -z "$cid" ]]; then
    warn "未找到运行中的 SolWind 容器。"
    run_compose logs --tail 50 solwind || true
    die "SolWind 容器未能启动。"
  fi

  info "正在等待 SolWind 健康检查通过（超时：${HEALTH_TIMEOUT}s）..."
  deadline=$(( $(date +%s) + HEALTH_TIMEOUT ))

  while true; do
    state_info="$("${DOCKER_CMD[@]}" inspect --format '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$cid" 2>/dev/null || echo "unknown unknown")"
    status="${state_info%% *}"
    health="${state_info#* }"

    if [[ "$health" == "healthy" ]]; then
      info "SolWind 已就绪（healthy）。"
      return 0
    fi
    if [[ "$status" == "exited" || "$status" == "dead" ]]; then
      warn "SolWind 容器异常退出（status: ${status}, health: ${health}）。"
      run_compose logs --tail 50 solwind || true
      die "SolWind 启动失败，请查看上方容器日志。"
    fi
    if (( $(date +%s) >= deadline )); then
      warn "等待健康检查超时（status: ${status}, health: ${health}）。"
      run_compose logs --tail 50 solwind || true
      die "SolWind 在 ${HEALTH_TIMEOUT}s 内未达到 healthy 状态，请查看上方容器日志。"
    fi
    sleep 2
  done
}

main() {
  parse_args "$@"
  check_platform
  require_tools
  ensure_docker

  if [[ "$UNINSTALL" -eq 1 ]]; then
    handle_uninstall
    exit 0
  fi
  if [[ "$PURGE" -eq 1 ]]; then
    handle_purge
    exit 0
  fi

  local raw_ver target_version download_base resolved_tag=""
  raw_ver="${REQ_VERSION:-${SCRIPT_RELEASE_VERSION:-latest}}"
  raw_ver="$(normalize_version "$raw_ver")"

  if [[ "$raw_ver" == "latest" ]]; then
    resolved_tag="$(resolve_latest_release_tag)"
    if [[ -n "$resolved_tag" ]]; then
      target_version="$(normalize_version "$resolved_tag")"
      download_base="${RELEASE_BASE_URL}/download/${resolved_tag}"
    else
      target_version="latest"
      download_base="${RELEASE_BASE_URL}/latest/download"
    fi
  elif [[ "$raw_ver" == "dev" ]]; then
    target_version="dev"
    resolved_tag="$(resolve_latest_prerelease_tag)"
    if [[ -n "$resolved_tag" ]]; then
      download_base="${RELEASE_BASE_URL}/download/${resolved_tag}"
    else
      download_base="${RELEASE_BASE_URL}/latest/download"
    fi
  else
    target_version="$raw_ver"
    download_base="${RELEASE_BASE_URL}/download/v${target_version}"
  fi

  local env_file="${INSTALL_DIR}/.env"
  local is_upgrade=0
  local old_version=""
  local eff_port="$REQ_PORT"
  local eff_addr="127.0.0.1"
  local eff_variant="managed"
  local eff_suffix=""
  local eff_network="${SOLWIND_NETWORK:-solwind}"

  if [[ "$PUBLIC" -eq 1 ]]; then
    eff_addr="0.0.0.0"
  fi
  if [[ "$HEADLESS" -eq 1 ]]; then
    eff_variant="headless"
    eff_suffix="-headless"
  fi

  if [[ -f "$env_file" ]]; then
    is_upgrade=1
    old_version="$(read_env_value "$env_file" "SOLWIND_VERSION")"
    local existing_port existing_addr existing_variant existing_network
    existing_port="$(read_env_value "$env_file" "PANEL_PORT")"
    existing_addr="$(read_env_value "$env_file" "PANEL_PUBLISH_ADDR")"
    existing_variant="$(read_env_value "$env_file" "SOLWIND_VARIANT")"
    existing_network="$(read_env_value "$env_file" "SOLWIND_NETWORK")"
    eff_port="${existing_port:-5088}"
    eff_addr="${existing_addr:-127.0.0.1}"
    eff_variant="${existing_variant:-managed}"
    eff_network="${existing_network:-solwind}"

    if [[ "$PORT_EXPLICIT" -eq 1 && "$REQ_PORT" != "$eff_port" ]]; then
      warn "已保留现有 .env（PANEL_PORT=${eff_port}），忽略 --port ${REQ_PORT}。"
    fi
    if [[ "$PUBLIC" -eq 1 && "$eff_addr" != "0.0.0.0" ]]; then
      warn "已保留现有 .env（PANEL_PUBLISH_ADDR=${eff_addr}），如需变更绑定地址请手动编辑 ${env_file}。"
    fi
    if [[ -n "$PUBLIC_URL" ]]; then
      warn "升级时不会修改已有的 media.proxy.publicBaseUrl；如需修改请前往面板「设置」调整并重启。"
    fi
    if [[ "$HEADLESS" -eq 1 && "$eff_variant" != "headless" ]]; then
      warn "已保留现有 .env（SOLWIND_VARIANT=${eff_variant}），升级时忽略 --headless。"
    fi

    info "检测到 ${INSTALL_DIR} 中已有部署，执行升级：${old_version:-未知} -> ${target_version}"
  else
    prepare_public_url "$eff_port"
    if [[ "$HEADLESS" -eq 1 ]]; then
      prepare_headless_inputs
    fi
    mkdir -p "$INSTALL_DIR"
  fi

  download_verified_compose "$download_base" "${INSTALL_DIR}/compose.yaml"

  if [[ "$is_upgrade" -eq 0 ]]; then
    UPSTREAM_TOKEN_PATH_RESOLVED=""
    if [[ "$HEADLESS" -eq 1 ]]; then
      write_headless_files
    fi

    (
      umask 077
      {
        printf '# Generated by SolWind installer\n'
        printf 'SOLWIND_VERSION=%s\n' "$target_version"
        printf 'SOLWIND_VARIANT=%s\n' "$eff_variant"
        printf 'SOLWIND_IMAGE_SUFFIX=%s\n' "$eff_suffix"
        printf 'PANEL_PUBLISH_ADDR=%s\n' "$eff_addr"
        printf 'PANEL_PORT=%s\n' "$eff_port"
        printf 'SOLWIND_NETWORK=%s\n' "$eff_network"
        if [[ -n "${COMPOSE_PROJECT_NAME:-}" ]]; then
          printf 'COMPOSE_PROJECT_NAME=%s\n' "$COMPOSE_PROJECT_NAME"
        fi
        if [[ -n "$UPSTREAM_TOKEN_PATH_RESOLVED" ]]; then
          printf 'UPSTREAM_TOKEN_PATH=%s\n' "$UPSTREAM_TOKEN_PATH_RESOLVED"
        fi
      } > "$env_file"
    )
    chmod 600 "$env_file"
    info "已写入 ${env_file}（权限 600）。"
  else
    if [[ "$old_version" != "$target_version" ]]; then
      update_env_version "$env_file" "$target_version"
    fi
  fi

  if [[ -n "${SOLWIND_IMAGE:-}" ]]; then
    info "使用自定义镜像 SOLWIND_IMAGE=${SOLWIND_IMAGE}（跳过拉取）。"
    "${DOCKER_CMD[@]}" image inspect "$SOLWIND_IMAGE" >/dev/null 2>&1 \
      || die "本地未找到镜像：${SOLWIND_IMAGE}"
  else
    info "正在拉取 SolWind 镜像（${target_version}，变体：${eff_variant}）..."
    run_compose pull
  fi

  local saved_public_base_url=""
  if [[ "$is_upgrade" -eq 0 ]]; then
    if [[ "$HEADLESS" -eq 1 ]]; then
      info "正在通过 deploy/configure-headless.js 写入 headless 上游配置..."
      run_compose run --rm --no-deps solwind \
        node deploy/configure-headless.js "$UPSTREAM_URL" "$UPSTREAM_ACCOUNT"
    fi
    if [[ -n "$PUBLIC_URL" ]]; then
      info "正在通过 deploy/configure-public-url.js 写入公共访问地址..."
      local pub_out=""
      pub_out="$(run_compose run --rm --no-deps solwind \
        node deploy/configure-public-url.js "$PUBLIC_URL")"
      printf '%s\n' "$pub_out"
      saved_public_base_url="$(printf '%s\n' "$pub_out" | sed -n 's/^Public base URL saved: //p' | tail -n 1)"
      saved_public_base_url="${saved_public_base_url//$'\r'/}"
    fi
  fi

  info "正在启动 SolWind..."
  run_compose up -d

  wait_for_healthy

  local bootstrap_token=""
  bootstrap_token="$(run_compose exec -T solwind sh -c 'if [ -f /data/panel/manager/bootstrap-token ]; then cat /data/panel/manager/bootstrap-token; fi' 2>/dev/null || true)"
  bootstrap_token="${bootstrap_token//$'\r'/}"

  printf '\n'
  printf '============================================================\n'
  if [[ "$is_upgrade" -eq 1 ]]; then
    printf 'SolWind 升级完成：%s -> %s\n' "${old_version:-未知}" "$target_version"
  else
    printf 'SolWind 安装完成：%s（%s）\n' "$target_version" "$eff_variant"
  fi
  printf '安装目录：%s\n' "$INSTALL_DIR"
  printf 'Docker 网络：%s\n' "$eff_network"
  printf '============================================================\n\n'

  if [[ "$is_upgrade" -eq 0 && -n "$PUBLIC_URL" ]]; then
    local panel_display_url="${PUBLIC_URL%/}"
    panel_display_url="${panel_display_url%/media}"
    printf '面板访问地址：%s\n' "$panel_display_url"
    if [[ -n "$saved_public_base_url" ]]; then
      printf '已配置 media.proxy.publicBaseUrl：%s\n' "$saved_public_base_url"
    fi
    printf '如需修改访问地址：前往面板「设置」修改 media.proxy.publicBaseUrl 并重启，或重新部署时通过 --public-url 指定。\n'
    if [[ "$eff_addr" == "0.0.0.0" && "$panel_display_url" == http://* ]]; then
      printf '安全提醒：当前面板绑定 0.0.0.0 且为明文 HTTP，公网暴露前请务必置于 TLS 反向代理之后。\n\n'
    elif [[ "$panel_display_url" == https://* ]]; then
      printf '反代提示：请确保 TLS 反向代理保留原始 Host 请求头，并对 SSE 路由关闭响应缓冲。\n\n'
    else
      printf '\n'
    fi
  elif [[ "$eff_addr" == "0.0.0.0" ]]; then
    printf '面板监听地址：http://<服务器IP>:%s\n' "$eff_port"
    printf '安全提醒：当前面板绑定 0.0.0.0 且为明文 HTTP，公网暴露前请置于 TLS 反向代理之后；访问域名或 IP 变更时请在面板「设置」更新 media.proxy.publicBaseUrl 并重启。\n\n'
  else
    printf '面板访问地址：http://127.0.0.1:%s\n' "$eff_port"
    printf '远程主机可通过 SSH 隧道访问：\n'
    printf '  ssh -N -L %s:127.0.0.1:%s <user>@<server>\n\n' "$eff_port" "$eff_port"
  fi

  if [[ -n "$bootstrap_token" ]]; then
    printf '初始化令牌（一次性，设置管理密码后自动删除）：\n'
    printf '  %s\n\n' "$bootstrap_token"
  else
    printf '初始化令牌：已消耗（管理密码已配置）。\n\n'
  fi

  printf '后续步骤：\n'
  printf '  1. 打开面板完成首次引导（设置管理密码、微信扫码登录、等待联系人与群同步）。\n'
  printf '  2. 在面板「OneBot 端点」创建后端端点与随机访问令牌。\n'
  printf '  3. 同机后端容器加入 Docker 网络 "%s" 后直连 ws://solwind:<端口>，远端后端可通过 compose.override.yaml 发布端口。\n' "$eff_network"
  printf '     适配器指南：https://github.com/%s/blob/main/adapters/README.md\n' "$REPO"
}

main "$@"
