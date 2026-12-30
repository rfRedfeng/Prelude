"""Manage the Prelude product version and local annotated Git tags."""
import argparse
import json
from pathlib import Path
import re
import subprocess


ROOT = Path(__file__).resolve().parents[1]
LEVELS = ("major", "minor", "patch")


def main():
    parser = argparse.ArgumentParser(description="查看或递增产品版本，给已提交的版本打本地标签")
    parser.add_argument("action", nargs="?", default="show", choices=("show", *LEVELS, "tag"))
    action = parser.parse_args().action
    manifest = ROOT / "extension/extension.json"
    clients = {
        ROOT / "cli/version.mjs": rb"^export const version = '([^']+)';\r?$",
        ROOT / "tools/eda-cosim-mcp/server.py": rb'^VERSION = "([^"]+)"\r?$',
        ROOT / "tools/cosim-mcp/server.mjs": rb"^const VERSION = '([^']+)';\r?$",
    }
    for project in [*(ROOT.parent / "examples").glob("0*/firmware"),
                    *(ROOT / "tools/prelude/firmware").glob("*/version.txt"),
                    *(ROOT / "examples").glob("mqtt-temperature/version.txt")]:
        record = project if project.is_file() else project / "version.txt"
        if not record.is_file():
            parser.error(f"缺少示例固件版本 {record}")
        clients[record] = rb"^v([^\r\n]+)\r?$"
    original = manifest.read_bytes()
    current = json.loads(original)["version"]
    if not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", current):
        parser.error("extension.json 需要三段数字版本号")
    originals = {manifest: original}
    spans = {}
    for path, pattern in clients.items():
        originals[path] = path.read_bytes()
        matches = list(re.finditer(pattern, originals[path], re.M))
        if len(matches) != 1 or matches[0][1] != current.encode():
            parser.error(f"CLI、MCP 或固件与插件版本不一致，请检查 {path.name}")
        spans[path] = matches[0].span(1)
    if action == "show":
        print(f"v{current}")
        return
    if action == "tag":
        if subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT):
            parser.error("工作区有未提交内容，请确认要标记的改动已提交")
        # Never move an existing tag or publish to a remote.
        tag = f"v{current}"
        subprocess.run(["git", "tag", "-a", tag, "-m", f"Prelude {tag}"], cwd=ROOT, check=True)
        print(tag)
        return
    parts = [int(n) for n in current.split(".")]
    i = LEVELS.index(action)
    parts[i] += 1
    parts[i + 1:] = [0] * (2 - i)
    new = ".".join(map(str, parts))
    # Preserve formatting and line endings. The SDK and Rust crates have
    # their own versions and do not change on product-only releases.
    pattern = rb'(?m)^([ \t]*"version"[ \t]*:[ \t]*")' + re.escape(current.encode()) + rb'"'
    updated, count = re.subn(pattern, lambda m: m[1] + new.encode() + b'"', original)
    if count != 1 or json.loads(updated)["version"] != new:
        parser.error("无法唯一定位插件版本")
    changes = {manifest: updated}
    for path, (start, end) in spans.items():
        changes[path] = originals[path][:start] + new.encode() + originals[path][end:]
    written = []
    try:
        for path, content in changes.items():
            written.append(path)
            path.write_bytes(content)
    except OSError:
        for path in written:
            path.write_bytes(originals[path])
        raise
    print(f"v{current} → v{new}")


if __name__ == "__main__":
    main()
