"""Restore exact release inputs, or obtain pinned vendor archives for engine development."""
import argparse
import hashlib
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LAB = ROOT / "lab"

# Feed only verified resources to the compiler. Never install the extension or
# extract archive paths. The checked-in digest list is the only output allowlist.
EMU = ("esp-emu-1.2.0-wasm.tar.gz",
       "https://github.com/espressif/esp-emulator/releases/download/v1.2.0/",
       "29cd94f779a7618d2646960dfb8897849e78a5e023de1da3ca831f658534a655")
ROMS = ("esp-rom-elfs-20260528.tar.gz",
        "https://github.com/espressif/esp-rom-elfs/releases/download/20260528/",
        "caa463d3cbef2430a5a35847c1d9f2f152403b17a802050927ff60c8da54fe46")
ENGINES = {
    "c3-core/core.tar.gz": ("mikroverk/esp32sim", "60e94fc398c7435fa393fff00d0f5fc1f31202f5",
                            "5d555027bf8323d4ffae58dbc00f5fb5ba90c2836a9070a3776ebdde714cec0f"),
    "upstream/alternate/stm32.tgz": ("danish9661/stm32-emu", "f17ac92af57f3759c33c51e3f2dd080ded3f8971",
                                     "b57602100026376930772531a77039bde0c46a1556b6a9277fcd3c3896c99b09"),
}
SVD_URL = "https://raw.githubusercontent.com/fullyautomated/st-svd/68cdcb4b913ad356422034f1965d9d287395f12a/"
SVD = {
    "STM32F103.svd": "282418e07af6f8c729dab86c458ee93e2542312ead2b0a7d602b5f692a803163",
    "STM32F407.svd": "419038b1fe00a79a9aafb95c0992dfbc6802c2ec4ab0cbd61e207450012b4023",
}
ROM_NAMES = ["esp32_rev300", "esp32c3_rev3", "esp32s3_rev0", "esp32c5_rev100",
             "esp32c6_rev0", "esp32p4_rev0", "esp32p4_rev300", "esp32s31_rev0"]


def output(path):
    if path.is_absolute() or ".." in path.parts or path.parts[0] != "lab":
        raise ValueError(f"非法资源路径 {path}")
    result = ROOT / path
    if result.resolve() != result:
        raise ValueError(f"资源路径不允许符号链接 {path}")
    return result


def manifest():
    entries = {}
    for line in (ROOT / "REBUILD-INPUTS.sha256").read_text(encoding="utf-8").splitlines():
        digest, name = line.split("  ", 1)
        target = output(Path(name))
        if not re.fullmatch("[0-9a-f]{64}", digest) or target in entries:
            raise ValueError(f"清单重复或格式错误 {name}")
        entries[target] = digest
    if not entries:
        raise ValueError("输入清单为空")
    return entries


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def missing(entries):
    needed = {}
    for path, expected in entries.items():
        if path.exists():
            if digest(path) != expected:
                raise ValueError(f"已存在的资源与清单不符，保留原件 {path.relative_to(ROOT)}")
        else:
            needed.setdefault(expected, []).append(path)
    return needed


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as stream:
        stream.write(data)


def materialize(needed, data):
    for path in needed.pop(hashlib.sha256(data).hexdigest(), []):
        save(path, data)


def restore(package, entries, check_only=False):
    # Verify the package independently of any local cache, even on repeat runs.
    needed = {}
    for path, expected in entries.items():
        needed.setdefault(expected, []).append(path)
    found = {}
    with zipfile.ZipFile(package) as archive:
        budget = 256 << 20
        for item in archive.infolist():
            if not needed:
                break
            if not item.filename.startswith("dist/") or item.is_dir():
                continue
            budget -= item.file_size
            if budget < 0 or item.file_size > 64 << 20:
                raise ValueError("EEXT 超出本版预期大小")
            data = archive.read(item)
            key = hashlib.sha256(data).hexdigest()
            if key in needed:
                found[key] = data
                del needed[key]
    if needed:
        raise ValueError("包与源码不匹配，缺少 " + ", ".join(
            str(p.relative_to(ROOT)) for paths in needed.values() for p in paths))
    if not check_only:
        for key, paths in missing(entries).items():
            for path in paths:
                save(path, found[key])


def fetch(path, url, expected, offline):
    if path.exists():
        if digest(path) != expected:
            raise ValueError(f"缓存摘要不符 {path.name}")
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as directory:
        tmp = Path(directory) / path.name
        if offline:
            shutil.copyfile(offline / path.name, tmp)
        else:
            subprocess.run(["curl", "--proto", "=https", "-fsSL", "--retry", "2",
                            "--max-time", "360", "-o", tmp, url], check=True)
        if digest(tmp) != expected:
            raise ValueError(f"上游归档摘要不符 {path.name}")
        path.hardlink_to(tmp)


def upstream(offline, entries):
    for name, pin in SVD.items():
        fetch(output(Path("lab/upstream/st-svd") / name), SVD_URL + name, pin, offline)
    for name, (repo, rev, pin) in ENGINES.items():
        fetch(output(Path("lab") / name), f"https://codeload.github.com/{repo}/tar.gz/{rev}", pin, offline)
    subset = {p: h for p, h in entries.items() if p.suffix == ".rom" or
              p.is_relative_to(LAB / "spice-mcu") or p.is_relative_to(LAB / "single-package-experiment")}
    needed = missing(subset)
    for name, base, pin in [EMU, ROMS]:
        path = output(Path("lab/downloads") / name)
        fetch(path, base + name, pin, offline)
        with tarfile.open(path) as archive:
            for item in archive:
                if not item.isfile():
                    continue
                if name == ROMS[0]:
                    if item.name not in {chip + "_rom.elf" for chip in ROM_NAMES}:
                        continue
                    dest = output(Path("lab/esp-rom-elfs") / item.name)
                    data = archive.extractfile(item).read()
                    if not dest.exists():
                        save(dest, data)
                    elif digest(dest) != hashlib.sha256(data).hexdigest():
                        raise ValueError(f"ELF 与归档不符 {item.name}")
                elif "/www/" in item.name:
                    data = archive.extractfile(item).read()
                else:
                    continue
                materialize(needed, data)
    if missing(subset):
        raise ValueError("上游归档未覆盖全部 ESP 模型、绑定与 ROM")
    print(f"已校验 {len(subset)} 项上游资源、两份 SVD 和两份内核源码归档，尚需编译其余资源")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--eext", type=Path, help="从同版独立安装包恢复清单资源，全程离线")
    source.add_argument("--verify-eext", type=Path, help="仅核对包内资源是否完整，不写入本地资源")
    source.add_argument("--upstream", action="store_true", help="准备引擎源码与 ESP 上游资源，仅供开发")
    parser.add_argument("--offline", type=Path, help="为 --upstream 指定本地归档目录")
    args = parser.parse_args()
    if args.offline and not args.upstream:
        parser.error("--offline 仅与 --upstream 一起使用")
    entries = manifest()
    if args.upstream:
        upstream(args.offline, entries)
        return
    if args.verify_eext:
        restore(args.verify_eext, entries, check_only=True)
        print(f"独立安装包已覆盖全部 {len(entries)} 项固定输入")
        return
    if args.eext:
        restore(args.eext, entries)
    needed = missing(entries)
    if needed:
        for paths in needed.values():
            for path in paths:
                print("缺少", path.relative_to(ROOT), file=sys.stderr)
        raise ValueError("资源未备齐，参见 src/README.md")
    print(f"已校验 {len(entries)} 个构建输入")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, zipfile.BadZipFile, tarfile.TarError, subprocess.CalledProcessError) as exc:
        sys.exit(f"资源准备失败 · {exc}")
