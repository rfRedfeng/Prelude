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
ANALYSIS = ("static", "transient", "sweep", "pwm", "pid", "plant", "bus", "report")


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
    functions = set()
    def visit(item):
        require(not re.search("嵌入式仿真|转仿真|仿真页|转换|SimulIDE", item["title"], re.I), "菜单仍含旧版转换入口")
        require(item["id"] not in ids and item["id"].startswith("prelude"), "菜单标识重复或缺少命名空间")
        ids.add(item["id"])
        if "menuItems" in item:
            for sub in item["menuItems"]:
                visit(sub)
        else:
            require(item["registerFn"] not in functions, "菜单动作重复")
            functions.add(item["registerFn"])
            require(re.fullmatch("[a-zA-Z][a-zA-Z0-9]*", item["registerFn"]), "无效菜单入口")
    require(set(m["headerMenus"]) == {"sch"}, "只允许普通原理图菜单")
    require(len(m["headerMenus"]["sch"]) == 1, "普通原理图只能注册一个 Prelude 菜单")
    group = m["headerMenus"]["sch"][0]
    require(group["title"] == "Prelude" and group["id"] == "preludeSource", "请核对 Prelude 菜单及其标识")
    visit(group)
    required = {"showLaws", "showVoltage", "showCurrent", "showPower", "quickProbe", "pidDevice", "clock", "toggleCurrent", "placeSwitch", "startPrelude", "pausePrelude", "resumePrelude", "stopPrelude"}
    groups = {item["id"]: item for item in group["menuItems"]}
    def check_group(key, title, entries):
        item = groups.get(key, {})
        require(item.get("title") == title and [sub.get("registerFn") for sub in item.get("menuItems", [])] == entries,
                f"请核对「{title}」菜单及动作")
    check_group("preludePage", "原理图", ["checkSchematic", "mapDevices", "trace", "placeSwitch"])
    check_group("preludeRun", "运行", ["startPrelude", "pausePrelude", "resumePrelude", "stopPrelude", "step", "stop"])
    check_group("preludeCircuitAnalysis", "电路分析", ["showLaws", "showVoltage", "showCurrent", "showPower",
                                                   "toggleVoltageLabels", "toggleCurrentLabels", "toggleCurrent"])
    measurements = [name for name in ANALYSIS if name not in ("pid", "plant")]
    check_group("preludeAnalysis", "测量与报告", ["analysis" + key.capitalize() for key in ("setup", *measurements, "off")])
    check_group("preludeControl", "控制与调参", ["analysisPlant", "analysisPid", "pidDevice"])
    require(required <= functions and not {"convertSheet", "stageSheet"} & functions, "请检查原理图控制菜单")
    return version, m


def check_panels(z, names, lock):
    expected = {"iframe/" + name + ".html" for name in
                ("analysis", "bindings", "clock", "com", "firmware", "meter", "mqtt", "pid-device", "pin-guide", "quick-probe", "circuit-laws")}
    views = ("voltage", "current", "power")
    expected.update(f"dist/view-{name}.html" for name in views)
    expected.update(f"dist/analysis-{key}.html" for key in ANALYSIS)
    expected.update(f"dist/{kind}-{slot}.html" for kind in ("panel", "log", "scope", "analyzer", "com", "mqtt")
                    for slot in range(1 if kind == "panel" else 0, 16))
    html = {n for n in names if n.endswith(".html")}
    require(html == expected, "面板文件集合不一致 " + ", ".join(sorted(expected ^ html)))
    panels = lock.get("panels")
    require(isinstance(panels, dict) and set(panels) == expected, "面板资源清单不完整")
    for name in sorted(expected):
        data = z.read(name)
        require(data.strip() and sha256(data).hexdigest() == panels[name], "面板摘要不符 " + name)
        require(not re.search(rb"<script\b[^>]*\bsrc\s*=", data, re.I), "面板脚本未内联 " + name)

    def template(name):
        content = (EXT / "iframe" / f"{name}.html").read_bytes()
        for script in ("sizing", "display-pixels", "pid-serial"):
            tag = f'<script src="../iframe/{script}.js"></script>'.encode()
            if tag in content:
                js = (EXT / "iframe" / f"{script}.js").read_bytes()
                require(js.strip(), "面板脚本为空 " + script)
                content = content.replace(tag, b"<script>" + js + b"</script>", 1)
        return content

    for file in sorted(n for n in expected if n.startswith("iframe/")):
        require(z.read(file) == template(PurePosixPath(file).stem), "面板与源码不符 " + file)
    serial = (EXT / "iframe/pid-serial.js").read_bytes()
    require(serial.strip() and z.read("iframe/pid-serial.js") == serial and
            b"<script>" + serial + b"</script>" in z.read("iframe/pid-device.html"), "串口调参面板缺少协议脚本")
    for key in views:
        marker = f"const view='{key}';".encode()
        actual = z.read(f"dist/view-{key}.html")
        require(marker in actual and actual == template("distribution").replace(b"const view='voltage';", marker, 1),
                "分布视图标识或内容不符 " + key)
    for key in ANALYSIS:
        marker = f"const tool='{key}';".encode()
        actual = z.read(f"dist/analysis-{key}.html")
        require(marker in actual and actual == template("analysis").replace(b"const tool='setup';", marker, 1),
                "分析面板工具标识或内容不符 " + key)
    for slot in range(16):
        marker = f"const slot={slot};".encode()
        for kind in ("panel", "log", "scope", "analyzer", "com", "mqtt"):
            file = "iframe/firmware.html" if kind == "panel" and slot == 0 else f"dist/{kind}-{slot}.html"
            data = z.read(file)
            require(marker in data, "面板窗口编号不符 " + file)
            if kind == "analyzer":
                require(b'analyzerDecoders' in data and b'<script id="decoders">' in data, "缺少协议解码器 " + file)
                continue
            original = template("firmware" if kind in ("panel", "log") else kind)
            if kind == "log":
                original = original.replace(b"const logOnly=false;", b"const logOnly=true;", 1)
            source_slot = b"const slot=-1;" if kind == "scope" else b"const slot=0;"
            require(data == original.replace(source_slot, marker, 1), "面板模板与源码不符 " + file)
    return len(panels)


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
        layout = z.read("dist/example-layouts.json")
        for blob in (code, layout):
            require(not re.search(rb"Cosim (?:Device|Instrument|Library|Port)|EDA-Cosim-(?:LA|SC)4|cosim\.(?:mqtt|com)-uart\.v1", blob),
                    "包内仍有旧版器件库标识")
        require(all(key in code for key in (b"Prelude Device", b"Prelude Instrument", b"Prelude Library",
                                           b"prelude.mqtt-uart.v1", b"prelude.com-uart.v1", b"checkSchematic")),
                "新版器件、连接器或原理图检查入口缺失")
        old_title = "嵌入式仿真"
        require(old_title.encode() not in code and json.dumps(old_title)[1:-1].encode() not in code.lower(),
                "入口仍带有旧版菜单名称")
        require(b"prelude-control-v1" in code and UUID.encode() in code, "入口或打包身份不符")
        require("dist/sim.wasm" not in names, "不得装入原仿真扩展")
        require({n for n in names if n.startswith("dist/f429-")} == {"dist/f429-bus-display.bin"},
                "F429 只分发三总线与 OLED 工程固件，请清理旧练习及其符号和停点")
        require(not any(t in code for t in (b"addSimulationEnginePullEventListener", b"prelude-engine-events",
                    b"sch_SimulationEngine", b"convertSheet", b"stageSheet", b"simulationSchematicSimulIDE")), "入口残留旧仿真页依赖")
        require(b"getNetlistFile" in code and b"generateIndicatorMarkers" in code and b"toggleCurrent" in code,
                "缺少原理图网表、标记或显示开关")
        require(b"prelude-analysis-v1" in code and b"pidDevice" in code, "分析面板或串口调参入口缺失")
        require("iframe/clock.html" in names and b"prelude-control-v1" in z.read("iframe/clock.html"), "缺少联算控制条")
        require("iframe/pin-guide.html" in names and "iframe/meter.html" in names, "缺少接线或测量面板")
        require("iframe/displays.html" not in names and not any(n.startswith("dist/display-") and n.endswith(".html")
                                                                 for n in names), "不应包含独立显示浮窗")
        lock = json.loads(z.read("dist/resources.json"))
        panel_count = check_panels(z, names, lock)
        pixels = (EXT / "iframe/display-pixels.js").read_bytes()
        require(pixels and pixels in z.read("iframe/firmware.html"), "器件面板未内联显示绘制脚本")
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
    print(profile, version, len(names), "个条目", len(declared), "个运行资源", panel_count, "个面板文件", sha256(package.read_bytes()).hexdigest())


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
