"""核对四个原理图工程和同批广场包，离线生成可独立解压的示例集。"""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import runpy
from zipfile import BadZipFile, ZIP_STORED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
EXAMPLES = ROOT / "examples"
OUTPUT = ROOT / "out/Prelude-examples.zip"
LICENSES = ("ESP-IDF-COPYRIGHT", "ESP-IDF-LICENSE", "FreeRTOS-LICENSE", "GCC-RUNTIME",
            "GPL-3.0", "Mbed-TLS-LICENSE", "Newlib-GCC", "Newlib-IDF")
GUIDE = {
    "01": ("温控灯", "设置 28、30、29、28 °C，观察灯灭、亮、保持亮、灭。"),
    "02": ("PWM 与虚拟仪器", "先断开两个开关，测 IO7 的 PWM。闭合 SW1 应常亮，再闭合 SW2 应熄灭。"),
    "03": ("LCD 与 OLED 双屏", "双击两块屏幕，核对 LCD 文字和 OLED 上的小猫。"),
    "04": ("三总线与 OLED", "双击 OLED1，调整 LX2 后检查第二行读数。MQTT 可不连接。"),
}


def digest(data):
    return sha256(data).hexdigest()


def checked_firmware(package, manifest, projects):
    """Check the supplied Marketplace bundle without relying on a local lab cache."""
    data = package.read_bytes()
    expected = (package.parent / "SHA256SUMS").read_text("utf-8").splitlines()
    if expected != [f"{digest(data)}  {package.name}"]:
        raise ValueError("广场包与同目录的 SHA256SUMS 不一致")
    pinned = {name: checksum for checksum, name in
              (s.split(maxsplit=1) for s in (ROOT / "src/REBUILD-INPUTS.sha256").read_text("utf-8").splitlines() if s)}
    with ZipFile(BytesIO(data)) as z:
        if len(z.namelist()) != len(set(z.namelist())) or z.testzip():
            raise ValueError("广场包文件重复或 CRC 校验失败")
        lock = json.loads(z.read("dist/resources.json"))
        if (json.loads(z.read("extension.json")) != manifest or lock["profile"] != "marketplace"
                or lock["version"] != manifest["version"]):
            raise ValueError("扩展身份、版本或打包配置不一致")
        assets = {a["id"]: a["sha256"] for a in lock["assets"]}
        if len(assets) != len(lock["assets"]):
            raise ValueError("扩展资源标识重复")
        images = {}
        for _, _, name, _ in projects:
            content = z.read("dist/" + name)
            if (digest(content) != assets[name] or digest(content) != pinned["lab/prelude-examples/" + name]
                    or ("v" + manifest["version"]).encode() + b"\0" not in content):
                raise ValueError(f"{name} 的包内资源、源码摘要或版本不一致")
            images["firmware/" + name] = content
    return images, digest(data)


def build(package, manifest):
    prepare = runpy.run_path(str(EXAMPLES / "prepare.py"))
    projects = prepare["PROJECTS"]
    if [name[:2] for name, *_ in projects] != list(GUIDE):
        raise ValueError("请先核对示例清单与四个配套工程")
    files, checksum = checked_firmware(package, manifest, projects)
    tag = "v" + manifest["version"]
    rows = []
    for name, image, dest, refs in projects:
        directory = EXAMPLES / name
        code = name[:2]
        title, goal = GUIDE[code]
        project = directory / f"Prelude-{code}.epro2"
        prepare["check_project"](project, refs)
        files[f"{name}/{project.name}"] = project.read_bytes()
        fw = directory / "firmware"
        if (fw / "version.txt").read_text("utf-8").strip() != tag:
            raise ValueError(f"{name} 的固件源码版本与广场包不符")
        sources = ["version.txt"]
        if image:
            sources += ["build.py", "CMakeLists.txt", "sdkconfig.defaults", "main/CMakeLists.txt", "main/main.c"]
            if code == "02":
                sources += ["main/layout.h", "main/sht31.c"]
            if code == "03":
                sources.append("kitten.h")
        else:
            sources.append("dashboard.h")
            for path in ["sensor-buses/buses.c", "generator/flash.ld"]:
                files[f"{name}/firmware/{Path(path).name}"] = (ROOT / "src/examples/f429" / path).read_bytes()
        for path in sources:
            files[f"{name}/firmware/{path}"] = (fw / path).read_bytes()
        rows.append(f"| [{code} {title}]({name}/{project.name}) | [`{dest}`](firmware/{dest}) | {goal} |")

    for path in ["LICENSE", "NOTICE", *(f"licenses/firmware/{n}.txt" for n in LICENSES)]:
        files[path] = (ROOT / path).read_bytes()
    files["README.md"] = f"""# Prelude {tag} · 四个普通原理图工程

先安装同批 `{package.name}`。解压示例集，任选一个 `.epro2` 导入为新工程，打开其中的普通原理图。
在停机状态双击 U1，若尚未绑定，请从本包根目录的 `firmware/` 导入对应 BIN。选择「Prelude → 联算控制条 → 开始」。
换机或重建主控时可再次导入。体验示例无需编译。01～03 使用 ESP32-C3，04 使用 STM32F429IG。

**仅用于仿真。04 启动时会写入并擦除虚拟 SPI Flash 的首扇区，请勿烧录到实体设备。**

| 工程 | 对应完整固件 | 操作与观察 |
| --- | --- | --- |
{chr(10).join(rows)}

## 源码与复核

各工程内的 `firmware/` 存放源码。完整仓库对应 `examples/同名工程目录/firmware/`。
01～03 在各自固件目录激活 ESP-IDF 5.5.6 后运行 `python3 build.py`。01 生成的 `temperature-led-c3.bin` 对应本包的 `thermal.bin`。
04 的 `buses.c` 和 `flash.ld` 分别来自仓库的 `src/examples/f429/sensor-buses/` 和 `src/examples/f429/generator/`。
使用 Arm GNU 13.2.1，在完整仓库根目录运行 `bash examples/04-Bus-Display/firmware/build.sh` 可复建 04。

本包保留 [LICENSE](LICENSE)、[NOTICE](NOTICE) 和 `licenses/firmware/` 中的 ESP-IDF 与运行库声明。第三方材料保留各自的许可条件。
解压后在根目录执行 `sha256sum -c SHA256SUMS` 校验。对应扩展包 SHA-256 为 `{checksum}`。扩展另行提供。
""".encode()
    for name, data in files.items():
        if not data or re.search(rb"(?i)/home/|/users/|/mnt/[a-z]/|\\users\\|\\\\wsl[.$]|file://", data):
            raise ValueError(f"{name} 为空或含个人路径")
    files["SHA256SUMS"] = "".join(f"{digest(data)}  {key}\n" for key, data in sorted(files.items())).encode()
    # Fixed metadata and stored bytes avoid host timestamps, permissions and zlib version differences.
    buffer = BytesIO()
    with ZipFile(buffer, "w", compression=ZIP_STORED) as archive:
        for name, data in sorted(files.items()):
            item = ZipInfo(name, (2026, 12, 30, 0, 0, 0))
            item.create_system = 3
            item.external_attr = 0o100644 << 16
            archive.writestr(item, data)
    return buffer.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__,
        epilog="先运行 bash tools/marketplace.sh marketplace 生成已验证的广场包及校验文件。本命令不访问 EDA，不上传文件。")
    parser.add_argument("--output", type=Path, default=OUTPUT, help="输出 ZIP 路径，默认 out/Prelude-examples.zip")
    args = parser.parse_args()
    if args.output.suffix.lower() != ".zip" or args.output.is_symlink():
        parser.error("输出必须为普通 ZIP 文件")
    try:
        manifest = json.loads((ROOT / "src/extension/extension.json").read_bytes())
        package = ROOT / "out/marketplace" / f"Prelude-v{manifest['version']}.eext"
        data = build(package, manifest)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_bytes(data)
        print(f"{digest(data)}  {args.output.name}")
    except (OSError, KeyError, ValueError, BadZipFile) as error:
        parser.exit(1, f"示例打包失败 · {error}\n")


if __name__ == "__main__":
    main()
