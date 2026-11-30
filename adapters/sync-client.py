"""Refresh private client copies. Run from any directory; no third-party tools needed."""

from pathlib import Path
import shutil
import tomllib


ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "clients/python/src/wechat_onebot_client"
PLUGINS = (
    "hermes/wechat_onebot",
    "astrbot/astrbot_plugin_wechat_onebot",
    "maibot/wechat_adapter",
)


def sync() -> None:
    version = tomllib.loads((ROOT / "clients/python/pyproject.toml").read_text())["project"]["version"]
    for plugin in PLUGINS:
        vendor = ROOT / "adapters" / plugin / "_vendor"
        vendor.mkdir(exist_ok=True)
        target = vendor / SOURCE.name
        if target.exists():
            shutil.rmtree(target)
        shutil.copytree(SOURCE, target, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
        (vendor / "__init__.py").write_text('"""Private dependencies; refreshed by adapters/sync-client.py."""\n')
        (vendor / "README.md").write_text(
            f"# Bundled WeChat OneBot client\n\n"
            f"Source: `clients/python/src/wechat_onebot_client/` in SolWind, version {version}.\n"
            "Licence: MIT (see LICENSE). The library is copied without modifications.\n"
            "Refresh all adapters with `python adapters/sync-client.py`; commit the result.\n"
            "CI checks exact parity with the source in the same repository revision.\n"
        )
        shutil.copyfile(ROOT / "adapters/client-LICENSE", vendor / "LICENSE")


if __name__ == "__main__":
    sync()
