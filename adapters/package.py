"""Build release archives with plugin contents at the archive root."""

from pathlib import Path
import sys
from zipfile import ZIP_DEFLATED, ZipFile


def package(version: str, output: Path) -> None:
    root = Path(__file__).resolve().parent
    for framework, plugin in (
        ("astrbot", "astrbot_plugin_wechat_onebot"),
        ("maibot", "wechat_adapter"),
    ):
        source = root / framework / plugin
        with ZipFile(output / f"solwind-adapter-{framework}-{version}.zip", "w", ZIP_DEFLATED) as archive:
            for file in sorted(source.rglob("*")):
                relative = file.relative_to(source)
                # Excludes dotfiles/dirs such as .github/ and .gitignore.
                if file.is_file() and not any(
                    part.startswith(".") or part == "__pycache__" for part in relative.parts
                ) and file.suffix != ".pyc":
                    archive.write(file, relative)


if __name__ == "__main__":
    package(sys.argv[1], Path.cwd())
