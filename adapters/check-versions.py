"""Check release metadata without importing a framework or installing YAML parsers."""
import json
import re
import sys
import tomllib
from pathlib import Path

root = Path(__file__).resolve().parents[1]
version = (root / "VERSION").read_text().strip()
if len(sys.argv) > 1 and sys.argv[1].removeprefix("v") != version:
    raise SystemExit(f"Tag {sys.argv[1]} differs from VERSION {version}")
values = {}
for relative in ("hermes/wechat_onebot/plugin.yaml", "astrbot/astrbot_plugin_wechat_onebot/metadata.yaml"):
    values[relative] = re.search(r"^version:\s*(\S+)\s*$", (root / "adapters" / relative).read_text(), re.M)[1]
relative = "maibot/wechat_adapter/"
values[relative + "_manifest.json"] = json.loads((root / "adapters" / relative / "_manifest.json").read_text())["version"]
values[relative + "pyproject.toml"] = tomllib.loads((root / "adapters" / relative / "pyproject.toml").read_text())["project"]["version"]
for path, actual in values.items():
    if actual != version:
        raise SystemExit(f"{path}: {actual} differs from VERSION {version}")
    print(f"{path}: {actual}")

workflows = [
    root / "adapters" / plugin / ".github/workflows/release.yml"
    for plugin in (
        "hermes/wechat_onebot",
        "astrbot/astrbot_plugin_wechat_onebot",
        "maibot/wechat_adapter",
    )
]
first = workflows[0].read_bytes()
for wf in workflows[1:]:
    if wf.read_bytes() != first:
        raise SystemExit(f"{wf.relative_to(root)} differs from {workflows[0].relative_to(root)}")
print(f"mirror release workflow: {len(workflows)} identical copies")
