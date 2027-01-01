"""Assemble the CLI, MCP, checked manual and offline reports without publishing."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo

ROOT = Path(__file__).resolve().parents[3]
ANALOG = ("ne555", "buck", "boost", "opamp", "ldo-switch")
TOOLS = ["LICENSE", "NOTICE", "licenses", "src/cli", "src/core", "src/kernel", "src/adapters",
         "src/sensor-sdk", "src/verification", "src/tools/cosim-mcp", "src/tools/eda-cosim-mcp",
         "src/examples/acceptance", "src/tools/prelude/analysis-kit.md", "src/examples/headless/analog.assets.json",
         *[f"src/examples/verification/{name}.case.json" for name in ANALOG]]
REPORTS = ["report.json", "power.json", "analysis/report.json", "analysis/report.html", "analysis/report.csv"]


def check(ok, message):
    if not ok:
        raise ValueError(message)


def git(*args):
    return subprocess.check_output(["git", "--no-optional-locks", *args], cwd=ROOT).decode().rstrip("\n")


def read(root, name):
    path = root / name
    check(path.resolve() == path and path.is_relative_to(root) and path.is_file(), f"文件无效 {name}")
    return path.read_bytes()


def checksums(root, names):
    return "".join(f"{sha256(read(root, name)).hexdigest()}  {name}\n" for name in names)


def archive(dest, root, entries):
    with ZipFile(dest, "x") as z:
        for source, target in sorted(entries):
            z.writestr(ZipInfo(target), read(root, source), compress_type=ZIP_DEFLATED)


def sources(local):
    flags = ["--others", "--exclude-standard"] if local else []
    names = git("ls-files", "-z", "--cached", *flags, "--", *TOOLS).split("\0")
    for name in set(names) - {""}:
        path = Path(name)
        if name == "src/tools/prelude/analysis-kit.md":
            yield name, "Prelude/README.md"
        elif name in ("LICENSE", "NOTICE") or path.suffix in (".ts", ".mjs", ".mts", ".json", ".txt", ".py"):
            if any(p.startswith(".") or "投稿" in p for p in path.parts) or "node_modules" in path.parts:
                continue
            if path.name.startswith("test_") or ".test." in name:
                continue
            if path.suffix == ".py" and path.parent != Path("src/tools/eda-cosim-mcp"):
                continue
            yield name, "Prelude/" + name


def test_tools(file, version):
    with TemporaryDirectory() as tmp, ZipFile(file) as z:
        z.extractall(tmp)
        root = Path(tmp) / "Prelude/src"
        command = ["node", "cli/cosim.mjs"]
        info = json.loads(subprocess.check_output([*command, "--version"], cwd=root))
        check("v" + info["version"] == version, "CLI 版本不符")
        subprocess.run([*command, "capabilities"], cwd=root, stdout=subprocess.DEVNULL, check=True)
        for name in ANALOG:
            result = json.loads(subprocess.check_output([
                *command, "verify", "--circuit", f"core/circuit/examples/{name}.json",
                "--assets", "examples/headless/analog.assets.json", "--case", f"examples/verification/{name}.case.json",
            ], cwd=root))
            check(result["status"] == "pass" and result["stopped"], "解压后的工具无法完成验收 " + name)
        # Only initialize and list. Do not issue a single host call.
        requests = [{"jsonrpc": "2.0", "id": i, "method": method, "params": {}}
                    for i, method in enumerate(["initialize", "tools/list"], 1)]
        lines = subprocess.check_output(["node", "tools/cosim-mcp/server.mjs", "--eda"], cwd=root, timeout=30,
                                        input="".join(json.dumps(q) + "\n" for q in requests), text=True)
        init, listing = [json.loads(line)["result"] for line in lines.splitlines()]
        check("v" + init["serverInfo"]["version"] == version, "MCP 版本不符")
        names = {t["name"] for t in listing["tools"]}
        check({"cosim_analysis", "cosim_verify", "cosim_status"} <= names and len(names) == 34, "MCP 工具缺失")
        print("CLI", version, len(ANALOG), "个无固件用例通过，MCP", len(names), "个工具")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evidence", type=Path, default=ROOT / "out/acceptance")
    parser.add_argument("--manual", type=Path, default=ROOT / "docs/manual/.vitepress/dist")
    parser.add_argument("--output", type=Path, default=ROOT / "out/analysis-kit")
    parser.add_argument("--working-tree", action="store_true", help="仅供本地开发，将未提交的工具源码标记为开发快照")
    args = parser.parse_args()
    evidence, manual, output = (p.resolve() for p in (args.evidence, args.manual, args.output))
    check(not output.exists(), "请指定新的输出目录，保留以前的交付物")
    commit = git("rev-parse", "HEAD")
    if args.working_tree:
        commit += " + local working tree"
    else:
        check(not git("status", "--porcelain"), "源码有未提交的修改，若需本地快照请使用 --working-tree")
    version = subprocess.check_output([sys.executable, ROOT / "src/tools/version.py"], text=True).strip()
    manifest = checksums(evidence, REPORTS)
    check(manifest == read(evidence, "SHA256SUMS").decode(), "报告校验失败")
    check(json.loads(read(evidence, "report.json"))["ok"] is True, "固件回归未通过")
    check(json.loads(read(evidence, "power.json"))["status"] == "pass", "数字电源回归未通过")
    report = json.loads(read(evidence, "analysis/report.json"))
    for run in (report, report["baseline"]):
        check("v" + run["summary"]["version"] == version and run["points"], "分析版本不符或无采样")
    check(read(manual, "analysis-tools.html") and version.encode() in read(manual, "index.html"), "需要同版教程")
    web = []
    for path in manual.rglob("*"):
        check(not path.is_symlink(), "教程不能包含链接文件")
        if path.is_file():
            check(path.suffix in {".css", ".js", ".html", ".json", ".png", ".svg", ".woff2", ".webp", ".gif"},
                  "意外教程资源 " + path.name)
            name = path.relative_to(manual).as_posix()
            web.append((name, "dist/" + name))
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as tmp:
        folder = Path(tmp) / "kit"
        for name in [*REPORTS, "SHA256SUMS"]:
            item = folder / "evidence" / name
            item.parent.mkdir(parents=True, exist_ok=True)
            item.write_bytes(read(evidence, name))
        check(manifest == checksums(folder / "evidence", REPORTS), "报告拷贝期间发生变化")
        archive(folder / "Prelude-tools.zip", ROOT, sources(args.working_tree))
        test_tools(folder / "Prelude-tools.zip", version)
        archive(folder / "Prelude-manual.zip", manual, web)
        (folder / "VERSION").write_text(version + "\n")
        (folder / "COMMIT").write_text(commit + "\n")
        files = ["VERSION", "COMMIT", "Prelude-tools.zip", "Prelude-manual.zip", "evidence/SHA256SUMS"]
        (folder / "SHA256SUMS").write_text(checksums(folder, files))
        folder.rename(output)
    print("已生成分析工具、教程及离线报告", output)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, subprocess.SubprocessError) as err:
        sys.exit("分析工具交付检查失败 · " + str(err))
