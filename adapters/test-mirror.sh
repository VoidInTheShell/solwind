#!/usr/bin/env bash
# Offline end-to-end test for adapters/mirror.sh and adapters/package.py using local bare repos.
set -euo pipefail

repo_root=$(git rev-parse --show-toplevel)
tmp=$(mktemp -d)
cleanup() {
  rm -rf "$tmp"
}
trap cleanup EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# Build an isolated monorepo clone preserving full history and current working-tree adapter files.
mono="$tmp/mono"
git clone --quiet "$repo_root" "$mono"
git -C "$mono" config user.name "Test Runner"
git -C "$mono" config user.email "test@example.invalid"

# Sync current working tree adapters/ and VERSION into the temp clone so the test works
# both before and after committing.
rm -rf "$mono/adapters"
cp -R "$repo_root/adapters" "$mono/adapters"
cp "$repo_root/VERSION" "$mono/VERSION"
if [ -n "$(git -C "$mono" status --porcelain)" ]; then
  git -C "$mono" add adapters VERSION
  git -C "$mono" commit --quiet -m "test: working tree snapshot"
fi

version=$(tr -d '[:space:]' < "$mono/VERSION")
tag="v${version}"
git -C "$mono" tag -f -a "$tag" -m "Release ${tag}" HEAD
mono_sha=$(git -C "$mono" rev-parse "refs/tags/${tag}^{commit}")

mirrors="$tmp/mirrors"
mkdir -p "$mirrors"
for repo in solwind-adapter-maibot solwind-adapter-astrbot solwind-adapter-hermes; do
  git init --quiet --bare --initial-branch=main "$mirrors/${repo}.git"
done

export MIRROR_REMOTE_BASE="file://${mirrors}/"

echo "[1/7] Checking --dry-run pushes nothing..."
dry_out=$(cd "$mono" && bash adapters/mirror.sh "$tag" --dry-run)
for repo in solwind-adapter-maibot solwind-adapter-astrbot solwind-adapter-hermes; do
  refs=$(git -C "$mirrors/${repo}.git" for-each-ref)
  [ -z "$refs" ] || fail "--dry-run pushed refs to ${repo}: ${refs}"
  grep -q "$repo" <<< "$dry_out" || fail "--dry-run output missing ${repo}"
done

echo "[2/7] Running initial mirror push and verifying root trees, history, and annotated tags..."
(cd "$mono" && bash adapters/mirror.sh "$tag")

expected_msg="SolWind adapter ${version} (solwind ${tag}, ${mono_sha})"

check_mirror() {
  local prefix="$1" repo="$2" required_file="$3"
  local bare="$mirrors/${repo}.git"

  local mono_tree mirror_tree
  mono_tree=$(git -C "$mono" rev-parse "${tag}:${prefix}")
  mirror_tree=$(git -C "$bare" rev-parse "refs/heads/main^{tree}")
  [ "$mono_tree" = "$mirror_tree" ] || fail "${repo}: mirror root tree (${mirror_tree}) != monorepo ${prefix} (${mono_tree})"

  local root_files
  root_files=$(git -C "$bare" ls-tree --name-only refs/heads/main)
  grep -qx "$required_file" <<< "$root_files" || fail "${repo}: missing ${required_file} at root"
  grep -qx "LICENSE" <<< "$root_files" || fail "${repo}: missing LICENSE at root"
  git -C "$bare" cat-file -e "refs/heads/main:.github/workflows/release.yml" \
    || fail "${repo}: missing .github/workflows/release.yml"

  local count
  count=$(git -C "$bare" rev-list --count refs/heads/main)
  [ "$count" -gt 1 ] || fail "${repo}: expected preserved history (>1 commits), got ${count}"

  local tag_type tag_target main_sha actual_msg
  tag_type=$(git -C "$bare" cat-file -t "refs/tags/${tag}")
  [ "$tag_type" = "tag" ] || fail "${repo}: ${tag} is '${tag_type}', expected annotated tag"
  tag_target=$(git -C "$bare" rev-parse "refs/tags/${tag}^{commit}")
  main_sha=$(git -C "$bare" rev-parse "refs/heads/main")
  [ "$tag_target" = "$main_sha" ] || fail "${repo}: tag commit (${tag_target}) != main (${main_sha})"
  actual_msg=$(git -C "$bare" tag -l --format='%(contents)' "$tag")
  [ "$actual_msg" = "$expected_msg" ] || fail "${repo}: tag message '${actual_msg}' != '${expected_msg}'"

  # Verify the mirror-side git archive command excludes .github/ and keeps root files.
  local zpath="$tmp/${repo}.zip"
  git -C "$bare" archive --format=zip --output="$zpath" "$tag" -- . ':!.github'
  python3 - "$zpath" "$required_file" <<'PY'
import sys, zipfile
zpath, req = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(zpath) as zf:
    names = zf.namelist()
    assert req in names, f"missing {req} in {zpath}"
    assert "LICENSE" in names, f"missing LICENSE in {zpath}"
    assert not any(n == ".github" or n.startswith(".github/") for n in names), f".github leaked into {zpath}"
PY
}

check_mirror "adapters/maibot/wechat_adapter" "solwind-adapter-maibot" "plugin.py"
check_mirror "adapters/astrbot/astrbot_plugin_wechat_onebot" "solwind-adapter-astrbot" "main.py"
check_mirror "adapters/hermes/wechat_onebot" "solwind-adapter-hermes" "plugin.yaml"

echo "[3/7] Checking idempotent second run is a no-op..."
before_refs=""
for repo in solwind-adapter-maibot solwind-adapter-astrbot solwind-adapter-hermes; do
  before_refs+="$(git -C "$mirrors/${repo}.git" show-ref)"$'\n'
done
rerun_out=$(cd "$mono" && bash adapters/mirror.sh "$tag")
after_refs=""
for repo in solwind-adapter-maibot solwind-adapter-astrbot solwind-adapter-hermes; do
  after_refs+="$(git -C "$mirrors/${repo}.git" show-ref)"$'\n'
  grep -q "${repo}: tag ${tag} already points to" <<< "$rerun_out" || fail "${repo}: expected skip message on rerun"
done
[ "$before_refs" = "$after_refs" ] || fail "second run modified mirror refs"

echo "[4/7] Checking adapters/package.py excludes .github/..."
pkg_out="$tmp/pkg"
mkdir -p "$pkg_out"
(cd "$pkg_out" && python3 "$mono/adapters/package.py" "$version")
python3 - "$pkg_out" "$version" <<'PY'
import sys, zipfile
from pathlib import Path
out, ver = Path(sys.argv[1]), sys.argv[2]
for fw, req in (("astrbot", "main.py"), ("maibot", "plugin.py")):
    zp = out / f"solwind-adapter-{fw}-{ver}.zip"
    with zipfile.ZipFile(zp) as zf:
        names = zf.namelist()
        assert req in names, f"{zp}: missing {req}"
        assert "LICENSE" in names, f"{zp}: missing LICENSE"
        assert not any(n.startswith(".github/") or n == ".github" for n in names), f"{zp}: .github present"
PY

echo "[5/7] Checking tag on another commit fails..."
hermes_bare="$mirrors/solwind-adapter-hermes.git"
orig_hermes_tag=$(git -C "$hermes_bare" rev-parse "refs/tags/${tag}")
prev_hermes_commit=$(git -C "$hermes_bare" rev-parse "refs/heads/main~1")
git -C "$hermes_bare" update-ref "refs/tags/${tag}" "$prev_hermes_commit"
if tag_err=$(cd "$mono" && bash adapters/mirror.sh "$tag" 2>&1); then
  fail "expected failure when mirror tag points to another commit"
fi
grep -q "already has tag ${tag}" <<< "$tag_err" || fail "unexpected error message for mismatched tag: ${tag_err}"
git -C "$hermes_bare" update-ref "refs/tags/${tag}" "$orig_hermes_tag"

echo "[6/7] Checking diverged mirror main fails (no force push)..."
# Advance monorepo to a new version v9.9.9
python3 - "$mono" <<'PY'
import json, re, sys
from pathlib import Path
root = Path(sys.argv[1])
(root / "VERSION").write_text("9.9.9\n")
for rel in ("adapters/hermes/wechat_onebot/plugin.yaml", "adapters/astrbot/astrbot_plugin_wechat_onebot/metadata.yaml"):
    p = root / rel
    p.write_text(re.sub(r"^version:\s*\S+", "version: 9.9.9", p.read_text(), flags=re.M))
m = root / "adapters/maibot/wechat_adapter/_manifest.json"
data = json.loads(m.read_text())
data["version"] = "9.9.9"
m.write_text(json.dumps(data, indent=2) + "\n")
pp = root / "adapters/maibot/wechat_adapter/pyproject.toml"
pp.write_text(re.sub(r'^version\s*=\s*"[^"]+"', 'version = "9.9.9"', pp.read_text(), flags=re.M))
PY
git -C "$mono" add VERSION adapters
git -C "$mono" commit --quiet -m "test: bump to 9.9.9"
git -C "$mono" tag -a v9.9.9 -m "Release v9.9.9" HEAD

# Introduce a diverging commit directly on the MaiBot mirror's main branch
diverge_clone="$tmp/diverge"
git clone --quiet "$mirrors/solwind-adapter-maibot.git" "$diverge_clone"
git -C "$diverge_clone" config user.name "Rogue Editor"
git -C "$diverge_clone" config user.email "rogue@example.invalid"
echo "manual edit" > "$diverge_clone/STRAY.txt"
git -C "$diverge_clone" add STRAY.txt
git -C "$diverge_clone" commit --quiet -m "rogue manual edit on mirror"
git -C "$diverge_clone" push --quiet origin main

if div_err=$(cd "$mono" && bash adapters/mirror.sh v9.9.9 2>&1); then
  fail "expected failure when mirror main has diverged"
fi
grep -qi "fast-forward" <<< "$div_err" || fail "unexpected error message for diverged main: ${div_err}"
if git -C "$mirrors/solwind-adapter-maibot.git" rev-parse -q --verify "refs/tags/v9.9.9" >/dev/null; then
  fail "v9.9.9 tag should not have been pushed after failed main push"
fi

echo "[7/7] Checking non-stable tag is rejected..."
if (cd "$mono" && bash adapters/mirror.sh "v${version}-dev.1" --dry-run >/dev/null 2>&1); then
  fail "expected non-stable tag to be rejected"
fi

echo "PASS: all 7 mirror test cases passed."
