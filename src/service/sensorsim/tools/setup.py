"""Install pinned, integrity-checked esp-emu assets without replacing local files."""
import argparse
import hashlib
import io
import os
from pathlib import Path
import platform
import tarfile
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
BASE = "https://github.com/espressif/esp-emulator/releases/download/v1.2.0/"
SUMS = {
    "x86_64-unknown-linux-gnu": "560236344fd69dc8d74bc862c79aea01f7a69ac626ae3f54b1b0946bbce078c1",
    "aarch64-unknown-linux-gnu": "5481a2840c6b521d57709d1f7cad03fbcfe9dbedafda28d7d2635d2cbbedabd5",
    "aarch64-apple-darwin": "2406dbec04bcb8ee207e512cbb98a8c5478c9dad94ee18f1b3b14c384ab5eb6f",
    "examples": "2951a0f7596a2e622cd9c1f034d68fc21549da2614467bde0f4e52115d75fbcb",
}
EXAMPLES = {
    "sensor": ("sht31.wasm", "i2c_sensor-esp32c3.bin"),
    "co2": ("mhz19b.wasm", "uart_mhz19b-esp32c3.bin"),
    "button": ("pushbutton.wasm", "gpio_button-esp32c3.bin"),
    "thermometer": ("tmp123.wasm", "spi_tmp123-esp32c3.bin"),
}


def read_archive(target, offline):
    filename = f"esp-emu-1.2.0-{target}.tar.gz"
    if offline:
        data = (offline / filename).read_bytes()
    else:
        with urllib.request.urlopen(BASE + filename, timeout=60) as response:
            data = response.read()
    if hashlib.sha256(data).hexdigest() != SUMS[target]:
        raise ValueError(f"{filename} SHA-256 不匹配")
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        return {Path(member.name).name: archive.extractfile(member).read()
                for member in archive if member.isfile()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", type=Path, help="存放两个官方压缩包的目录")
    args = parser.parse_args()
    target = {
        ("Linux", "x86_64"): "x86_64-unknown-linux-gnu",
        ("Linux", "aarch64"): "aarch64-unknown-linux-gnu",
        ("Darwin", "arm64"): "aarch64-apple-darwin",
    }.get((platform.system(), platform.machine()))
    if not target:
        parser.error("当前平台无预设安装包")
    emu = ROOT / "emu/v1.2.0/esp-emu"
    assets = {emu: read_archive(target, args.offline)["esp-emu"]}
    models = read_archive("examples", args.offline)
    for folder, files in EXAMPLES.items():
        for name in files:
            assets[ROOT / "examples" / folder / name] = models[name]
    assets[ROOT / "examples/sensor-wrongpin/sht31.wasm"] = models["sht31.wasm"]
    for path, content in assets.items():
        if path.exists() and path.read_bytes() != content:
            parser.error(f"本地文件与官方版本不同，已停止安装 {path.relative_to(ROOT)}")
    for path, content in assets.items():
        if path.exists():
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent) as tmp:
            tmp.write(content)
            tmp.flush()
            os.chmod(tmp.name, 0o755 if path == emu else 0o644)
            os.link(tmp.name, path)
    if not os.access(emu, os.X_OK):
        parser.error("请为已有的 esp-emu 设置执行权限")
    print("esp-emu 1.2.0 和示例资源已校验就绪")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, tarfile.TarError) as exc:
        raise SystemExit(f"安装失败，支持 --offline 指定官方包目录。{exc}")
