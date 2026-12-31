"""Fail closed on a mixed profile, stale version, or incomplete Marketplace package."""
import argparse
from hashlib import sha256
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
from zipfile import ZipFile, BadZipFile

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
EXT = SRC / "extension"
UUID = "2e5226685b954c85b44a0765bcf6c44b"
FORBIDDEN = (b"da6f02cde1cd4384abe56140588973b1", b"simulation-with-simulide",
             b"local-simulide-cosim", b"/home/", b"/Users/", b"\\Users\\", b"\\\\wsl.localhost")
PROFILES = ("marketplace", "development", "compat")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def source():
    version = subprocess.check_output([sys.executable, SRC / "tools/version.py"], text=True).strip()
    m = json.loads((EXT / "extension.json").read_bytes())
    for key, value in dict(uuid=UUID, name="maplen-prelude", displayName="Prelude", publisher="Maplen",
                           categories=["Schematic"], entry="./dist/index", dependentExtensions={},
                           license="Apache-2.0", version=version[1:], engines={"eda": "^4.1.0"}).items():
        require(m.get(key) == value, "清单字段错误 " + key)
    require(re.fullmatch("[a-z0-9-]{5,30}", m["name"]) and re.fullmatch("[0-9a-f]{32}", m["uuid"]), "商店标识格式错误")
    require(m["description"].strip() and m["activationEvents"]["onStartupFinished"], "缺少说明或启动事件")
    require(m["homepage"].startswith("https://") and m["bugs"].startswith("https://"), "教程或问题入口无效")
    require(m["images"]["logo"] == "./images/logo.png", "请使用 Prelude 品牌图标")
    logo = (EXT / "images/logo.png").read_bytes()
    require(logo.startswith(b"\x89PNG\r\n\x1a\n") and len(logo) <= 5 * 1024 ** 2, "图标损坏或过大")
    require(UUID in (SRC / "tools/eda-cosim-mcp/server.py").read_text(), "MCP 扩展身份不匹配")
    require(version in (EXT / "CHANGELOG.md").read_text() and version in (ROOT / "CHANGELOG.md").read_text(), "缺少同版更新记录")
    require("Prelude → 示例" in (EXT / "README.md").read_text(), "上架说明缺少示例入口")
    require("#嘉立创EDA AI生态热身赛" in (ROOT / "README.md").read_text(), "仓库缺少参赛话题")
    ids = set()
    def visit(item):
        require(item["id"] not in ids and item["id"].startswith("prelude"), "菜单标识重复或缺少命名空间")
        ids.add(item["id"])
        if "menuItems" in item:
            for sub in item["menuItems"]:
                visit(sub)
        else:
            require(re.fullmatch("[a-zA-Z][a-zA-Z0-9]*", item["registerFn"]), "无效菜单入口")
    for section in ("sch", "simulationSchematicSimulIDE"):
        group, = m["headerMenus"][section]
        require(group["title"] == "Prelude", "缺少独立菜单")
        visit(group)
    return version, m


def check(package, profile, version, manifest):
    require(package.name == f"Prelude-{version}.eext", "文件名与产品版本不符")
    with ZipFile(package) as z:
        names = set(z.namelist())
        require(len(names) == len(z.namelist()) and not z.testzip(), "重复文件或 CRC 校验失败")
        require(json.loads(z.read("extension.json")) == manifest, "成包清单与源码不一致")
        for name in names:
            path = PurePosixPath(name)
            require(not path.is_absolute() and ".." not in path.parts and "\\" not in name, "路径非法 " + name)
            require(path.parts[0] in {"dist", "iframe", "images", "locales", "licenses", "NOTICE", "LICENSE",
                                     "README.md", "CHANGELOG.md", "extension.json"}, "未批准的根文件 " + name)
            if path.suffix in {".js", ".json", ".html"}:
                content = z.read(name)
                if name == "dist/index.js":
                    # Allow one read-only listener check, never a provider identity in the manifest.
                    probe = b'isEventListenerAlreadyExist("da6f02cde1cd4384abe56140588973b1.sim-engine-monitor")'
                    content = content.replace(probe, b"", 1)
                require(not any(x in content for x in FORBIDDEN), "发现原扩展身份或私有路径 " + name)
            require(path.suffix.lower() not in {".eext", ".epro2", ".map", ".mp4", ".epru", ".pem"}, "意外资源 " + name)
        for name in ("README.md", "CHANGELOG.md", "images/logo.png", "LICENSE"):
            require(z.read(name) == (EXT / name).read_bytes(), "包内文件滞后 " + name)
        require(z.read("NOTICE") == (ROOT / "NOTICE").read_bytes(), "NOTICE 不匹配")
        for name in ("ESP-EMU-LICENSE", "C3-LICENSE", "STM32-LICENSE", "STM32F429-LICENSE",
                     "PAKO-LICENSE.txt", "STM32-EMU-LICENSE.txt", "ST-PIN-LICENSE.txt"):
            require(z.read("dist/" + name), "许可缺失 " + name)
        for name in ("Rust-NOTICES.txt", "ESP-PROTOCOL-NOTICES.txt", "SDK-LICENSE.txt"):
            require(z.read("licenses/" + name), "声明缺失 " + name)
        code = z.read("dist/index.js")
        require(b"prelude-control-v1" in code and UUID.encode() in code, "入口或打包身份不符")
        require("dist/sim.wasm" not in names, "不得装入原仿真扩展")
        require({n for n in names if n.startswith("dist/f429-")} == {"dist/f429-bus-display.bin"},
                "F429 只分发三总线与 OLED 工程固件，请清理旧练习及其符号和停点")
        require(b"addSimulationEnginePullEventListener" in code and b"prelude-engine-events" in code, "缺少仿真启停联动")
        require(b"replaceHeaderMenus" in code, "缺少顶部 Prelude 菜单同步")
        require(b"SESSION_STATE" in code and b"sch_SimulationEngine" in code, "缺少联算状态回传")
        require(b"STREAM_DATA" in code, "缺少原生仪器与灯体 STREAM_DATA 推帧")
        require("iframe/pin-guide.html" in names and "iframe/meter.html" in names, "缺少接线或测量面板")
        require("iframe/displays.html" not in names and not any(n.startswith("dist/display-") and n.endswith(".html")
                                                                 for n in names), "不应包含独立显示浮窗")
        pixels = (EXT / "iframe/display-pixels.js").read_bytes()
        for slot in range(16):
            panel = "iframe/firmware.html" if slot == 0 else f"dist/panel-{slot}.html"
            require(pixels and pixels in z.read(panel), "器件面板未内联显示绘制脚本 " + panel)
        lock = json.loads(z.read("dist/resources.json"))
        require(lock["profile"] == profile and lock["version"] == version[1:], "发布配置不一致")
        declared = {r["id"]: r["sha256"] for r in lock["assets"]}
        actual = {n[5:]: sha256(z.read(n)).hexdigest() for n in names
                  if n.startswith("dist/") and (n.endswith((".wasm", ".bin", ".rom")) or n == "dist/example-layouts.json")}
        require(declared == actual and len(declared) == len(lock["assets"]), "资源摘要或数量不符")
        require(set(json.loads(z.read("dist/example-layouts.json"))) == {"pwm", "displays", "buses"}, "示例布局不完整")
        for name in ("debug-assets.json", "families/assets.json", "stm32/machine/assets.json"):
            for key, expected in json.loads((SRC / "kernel" / name).read_bytes()).items():
                require(sha256(z.read("dist/" + key)).hexdigest() == expected, "登记资源不符 " + key)
    subprocess.run([sys.executable, SRC / "tools/prelude/prepare.py", "--verify-eext", package], check=True)
    print(profile, version, len(names), "个条目", len(declared), "个运行资源", sha256(package.read_bytes()).hexdigest())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--source", action="store_true")
    group.add_argument("--check", type=Path)
    parser.add_argument("--profile", default="marketplace", choices=PROFILES)
    args = parser.parse_args()
    try:
        tag, manifest = source()
        print("Prelude 清单通过", tag, UUID)
        if not args.source:
            check(args.check or ROOT / "out" / args.profile / f"Prelude-{tag}.eext", args.profile, tag, manifest)
    except (ValueError, KeyError, OSError, BadZipFile, subprocess.CalledProcessError) as error:
        sys.exit(f"发布检查未通过 · {error}")
