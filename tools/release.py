"""Stage a locally verified EEXT for review. This command never publishes."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / 'src'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--debug', action='store_true')
    args = parser.parse_args()
    version = subprocess.check_output(
        [sys.executable, SRC / 'tools/version.py'], text=True).strip()
    suffix = '-debug' if args.debug else ''
    source = SRC / 'extension/build/dist' / ('debug' if args.debug else '')
    package = source / f'local-simulide-cosim_{version}.eext'
    with ZipFile(package) as z:
        if z.testzip() or len(z.namelist()) != len(set(z.namelist())):
            parser.error('安装包损坏或包含重复文件')
        manifest = json.loads(z.read('extension.json'))
        title = 'Prelude ' + version[1:] + (' · 调试开发版' if args.debug else '')
        if (manifest['version'] != version[1:] or manifest['displayName'] != title
                or manifest['license'] != 'AGPL-3.0-or-later'
                or manifest['name'] != 'simulation-with-simulide'):
            parser.error('安装包与产品版本、类型或许可不匹配')
        for name in ('dist/index.js', 'dist/SIM-LICENSE', 'dist/UPSTREAM-LICENSE',
                     'dist/UPSTREAM-copyright.txt', 'dist/STM32-LICENSE',
                     'dist/ESP-EMU-LICENSE', 'dist/C3-LICENSE'):
            if not z.read(name):
                parser.error('缺少资源或许可 ' + name)
        if z.read('images/logo.png') != (SRC / 'extension/images/logo.png').read_bytes():
            parser.error('图标与源文件不匹配')
    dest = ROOT / 'out/releases' / (version + suffix)
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists():
        parser.error('此版本目录已存在，请先核对并归档原产物')
    with TemporaryDirectory(dir=dest.parent) as tmp:
        stage = Path(tmp)
        target = stage / f'Prelude-{version}{suffix}.eext'
        shutil.copyfile(package, target)
        digest = hashlib.sha256(target.read_bytes()).hexdigest()
        (stage / 'SHA256SUMS').write_text(f'{digest}  {target.name}\n', encoding='utf-8')
        stage.rename(dest)
    print(dest / target.name)


if __name__ == '__main__':
    main()
