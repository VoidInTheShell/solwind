#!/usr/bin/env bash
# Mirror each adapter directory in solwind to its standalone repository at a stable tag.
# Usage: adapters/mirror.sh <vX.Y.Z> [--dry-run]
set -euo pipefail

usage() {
  echo "Usage: $0 <vX.Y.Z> [--dry-run]" >&2
  exit 2
}

tag=""
dry_run=false
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=true ;;
    -h|--help) usage ;;
    -*) echo "Unknown option: $arg" >&2; usage ;;
    *)
      if [ -n "$tag" ]; then
        usage
      fi
      tag="$arg"
      ;;
  esac
done

if [ -z "$tag" ]; then
  usage
fi

if [[ ! "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Error: '$tag' is not a stable tag (expected vX.Y.Z)" >&2
  exit 1
fi

repo_root=$(git rev-parse --show-toplevel)
cd "$repo_root"

tag_commit=$(git rev-parse --verify "refs/tags/${tag}^{commit}" 2>/dev/null) || {
  echo "Error: tag '$tag' does not exist in this repository" >&2
  exit 1
}

python3 adapters/check-versions.py "$tag"

version="${tag#v}"
remote_base="${MIRROR_REMOTE_BASE:-git@github.com:VoidInTheShell/}"
remote_base="${remote_base%/}/"
tag_message="SolWind adapter ${version} (solwind ${tag}, ${tag_commit})"
tagger=$(git show -s --format='%cn <%ce> %cd' --date=raw "$tag_commit")

# Table: "<prefix>|<mirror repo>|<env var holding deploy key or key path>"
ADAPTERS=(
  "adapters/maibot/wechat_adapter|solwind-adapter-maibot|MIRROR_KEY_MAIBOT"
  "adapters/astrbot/astrbot_plugin_wechat_onebot|solwind-adapter-astrbot|MIRROR_KEY_ASTRBOT"
  "adapters/hermes/wechat_onebot|solwind-adapter-hermes|MIRROR_KEY_HERMES"
)

tmp_dir=""
cleanup() {
  if [ -n "$tmp_dir" ] && [ -d "$tmp_dir" ]; then
    rm -rf "$tmp_dir"
  fi
}
trap cleanup EXIT

prepare_ssh() {
  local key_var="$1"
  local remote="$2"
  local key_val="${!key_var:-}"

  if [[ "$remote" == file://* || "$remote" == /* ]]; then
    unset GIT_SSH_COMMAND
    return 0
  fi

  if [ -z "$key_val" ]; then
    echo "Error: missing deploy key in ${key_var} for ${remote}" >&2
    exit 1
  fi

  if [ -z "$tmp_dir" ]; then
    tmp_dir=$(mktemp -d)
    chmod 700 "$tmp_dir"
  fi

  local key_file
  if [[ "$key_val" != *$'\n'* && -f "$key_val" ]]; then
    key_file="$key_val"
  else
    key_file="${tmp_dir}/${key_var}.key"
    (
      umask 077
      if [[ "$key_val" == *$'\n' ]]; then
        printf '%s' "$key_val" > "$key_file"
      else
        printf '%s\n' "$key_val" > "$key_file"
      fi
    )
  fi

  local known_hosts="${tmp_dir}/known_hosts"
  if [ ! -f "$known_hosts" ]; then
    (
      umask 077
      if [ -n "${MIRROR_KNOWN_HOSTS:-}" ] && [ -f "${MIRROR_KNOWN_HOSTS}" ]; then
        cp "${MIRROR_KNOWN_HOSTS}" "$known_hosts"
      else
        # Published GitHub SSH Ed25519 host key (SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU)
        printf '%s\n' 'github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl' > "$known_hosts"
      fi
    )
  fi

  export GIT_SSH_COMMAND="ssh -i '${key_file}' -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile='${known_hosts}' -o BatchMode=yes"
}

for entry in "${ADAPTERS[@]}"; do
  IFS='|' read -r prefix repo key_var <<< "$entry"
  remote="${remote_base}${repo}.git"

  split_sha=$(git subtree split --prefix="$prefix" "$tag_commit" 2>/dev/null)
  if [ -z "$split_sha" ]; then
    echo "Error: git subtree split produced no commit for ${prefix} at ${tag}" >&2
    exit 1
  fi

  commit_count=$(git rev-list --count "$split_sha")

  if [ "$dry_run" = true ]; then
    echo "=== ${repo} (${prefix}) ==="
    echo "  remote:  ${remote}"
    echo "  split:   ${split_sha} (${commit_count} commits)"
    echo "  tag:     ${tag} -> ${tag_message}"
    echo "  root:"
    git ls-tree --name-only "$split_sha" | sed 's/^/    /'
    continue
  fi

  prepare_ssh "$key_var" "$remote"

  ls_out=$(git ls-remote "$remote" "refs/tags/${tag}" "refs/tags/${tag}^{}")
  direct_sha=""
  peeled_sha=""
  while IFS=$'\t' read -r oid ref; do
    case "$ref" in
      "refs/tags/${tag}^{}") peeled_sha="$oid" ;;
      "refs/tags/${tag}") direct_sha="$oid" ;;
    esac
  done <<< "$ls_out"

  remote_tag_commit="${peeled_sha:-$direct_sha}"
  if [ -n "$remote_tag_commit" ]; then
    if [ "$remote_tag_commit" = "$split_sha" ]; then
      echo "${repo}: tag ${tag} already points to ${split_sha}; skipping."
      continue
    fi
    echo "Error: ${repo} already has tag ${tag} on ${remote_tag_commit} (expected ${split_sha})" >&2
    exit 1
  fi

  echo "${repo}: pushing ${split_sha} (${commit_count} commits) to main..."
  if ! git push "$remote" "${split_sha}:refs/heads/main"; then
    echo "Error: fast-forward push to ${repo} main failed (mirror may have diverged)" >&2
    exit 1
  fi

  tag_oid=$(git mktag <<EOF
object ${split_sha}
type commit
tag ${tag}
tagger ${tagger}

${tag_message}
EOF
  )

  echo "${repo}: pushing annotated tag ${tag} (${tag_oid})..."
  if ! git push "$remote" "${tag_oid}:refs/tags/${tag}"; then
    echo "Error: pushing tag ${tag} to ${repo} failed" >&2
    exit 1
  fi
done
