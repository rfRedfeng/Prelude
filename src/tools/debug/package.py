"""Create a private developer kit in a fresh directory, without touching the RC."""
from hashlib import sha256
from pathlib import Path
from shutil import copy2
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZIP_DEFLATED
import argparse
import json
import re

root = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser()
parser.add_argument('--base', type=Path, required=True, help='Unpacked Prelude-Source for the same version')
parser.add_argument('--output', type=Path, required=True, help='New local directory')
parser.add_argument('--screenshot', type=Path)
parser.add_argument('--projects', type=Path, help='Unpacked matching Prelude-Release, for a combined user and source kit')
parser.add_argument('--guide-images', type=Path, help='Reviewed Windows screenshots for the offline guide')
args = parser.parse_args()
base, output = args.base.resolve(), args.output.resolve()
zip_path = output.with_suffix('.zip')
if output.exists() or zip_path.exists():
    parser.error('选择未使用的输出目录，保留已有交付物')
output.parent.mkdir(parents=True, exist_ok=True)
staging = TemporaryDirectory(dir=output.parent)
dest = Path(staging.name) / output.name
version = json.loads((root / 'extension/extension.json').read_text())['version']
source = root / 'extension/build/dist/debug' / f'local-simulide-cosim_v{version}.eext'
pins = json.loads((root / 'kernel/debug-assets.json').read_text())
pins.update(json.loads((root / 'kernel/families/assets.json').read_text()))
pins.update(json.loads((root / 'kernel/machine/assets.json').read_text()))
machine_licenses = ['STM32-EMU-LICENSE.txt', 'PAKO-LICENSE.txt']
with ZipFile(source) as archive:
    manifest = json.loads(archive.read('extension.json'))
    if (manifest['displayName'] != f'Prelude {version} · 调试开发版'
            or manifest['uuid'] != 'da6f02cde1cd4384abe56140588973b1' or archive.testzip()):
        raise ValueError('调试包标识或校验错误')
    for name, digest in pins.items():
        if sha256(archive.read('dist/' + name)).hexdigest() != digest:
            raise ValueError(name)
    for name in machine_licenses:
        if archive.read('dist/' + name) != (root / 'kernel/machine' / name).read_bytes():
            raise ValueError(name)
    assets = ''.join(sha256(archive.read(name)).hexdigest() + '  ' + name + '\n'
                     for name in sorted(archive.namelist()) if not name.endswith('/'))

def copy(src, rel):
    if Path(rel).is_absolute() or '..' in Path(rel).parts:
        raise ValueError(rel)
    out = dest / rel
    out.parent.mkdir(exist_ok=True, parents=True)
    copy2(src, out)

def checked(name, digest):
    file = root / name
    if file.is_symlink() or sha256(file.read_bytes()).hexdigest() != digest:
        raise ValueError(name)
    copy(file, name)

def reviewed(directory, paths, digest):
    paths = sorted(paths, key=lambda p: p.parts)
    listing = ''.join(f'{sha256((directory / p).read_bytes()).hexdigest()}  {p.as_posix()}\n' for p in paths)
    if sha256(listing.encode()).hexdigest() != digest:
        raise ValueError('测试文件与审核清单不一致 ' + str(directory.relative_to(root)))
    for path in paths:
        file = directory / path
        copy(file, file.relative_to(root))

# Reuse only the checked-in resource list of the frozen source delivery.
if json.loads((base / 'extension/extension.json').read_text())['version'] != version:
    raise ValueError('源码快照版本不一致')
for entry in (base / 'checksums.sha256').read_text().splitlines():
    digest, name = entry.split('  ', 1)
    if not name.startswith(('lab/', 'licenses/')) or name == 'licenses/plugin-assets.sha256':
        continue
    file = (base / name).resolve()
    if not file.is_relative_to(base) or sha256(file.read_bytes()).hexdigest() != digest:
        raise ValueError(name)
    copy(file, name)
(dest / 'licenses/plugin-assets.sha256').write_text(assets)
for folder in ('core', 'kernel', 'adapters', 'sensor-sdk', 'cli', 'verification', 'examples', 'tests',
               'tools/debug', 'tools/cosim-mcp', 'tools/eda-cosim-mcp', 'extension/build',
               'extension/config', 'extension/src', 'extension/iframe', 'extension/images', 'extension/locales'):
    for f in (root / folder).rglob('*'):
        rel = f.relative_to(root)
        if f.is_symlink() or not f.is_file():
            continue
        upstream = rel.parts[:2] == ('tests', 'upstream')
        if f.suffix not in {
            '.rs', '.in', '.ts', '.mts', '.js', '.mjs', '.json', '.py', '.html', '.css', '.toml',
            '.png', '.sh', '.c', '.h', '.ld', '.S', '.s', '.txt', '.svg', '.cpp', '.ino',
        } and not (upstream and (f.suffix == '.md' or f.name.startswith('sdkconfig.defaults'))):
            continue
        if any(i in ('__pycache__', 'tmp', 'dist', 'node_modules', 'schematic-probe') or i.startswith('.') for i in rel.parts):
            continue
        copy(f, rel)
for name in ('tools/version.py', 'tools/prelude/build.sh', 'extension/.edaignore', 'extension/LICENSE',
             'extension/extension.json', 'extension/package.json', 'extension/package-lock.json', 'extension/tsconfig.json',
             'lab/c3-core/dual-gpio/tx.bin', 'lab/c3-core/dual-gpio/rx.bin'):
    copy(root / name, name)
# Unpaired SimulIDE smoke test (one switch, LED and resistor).
checked(Path('lab/sheet/example.sim'), '840f8440bff485503ab48e42324c99dbd95449742a164ebf360fc9dcbdbcfd8a')

# Keep runtime Flash support separate from both the original and debug builds.
for name, digest in {
    'c3.wasm': 'b9a63e6eab7b624cbc595f9a9da7172b4714af01a2368c0a89a0b50eb46e6027',
    's3.wasm': 'cbd1569c94151efb67f6110ffe2988f8655788cf2c657f83d32130657c0c4095',
    'c3-nvs.bin': '1c253083033c47c78cd7c0a65bc6f5895019f9af20fc76daa8be0de365422f35',
    's3-nvs.bin': 'e3946a1f956c759b356bbb4b49b61700a39bea8419e7632b1cf585130bf06755',
}.items():
    checked(Path('lab/esp-flash-core') / name, digest)

# Real directory-import and Flash-update tests need only the images and
# relative-path flash manifests. Never copy an ESP-IDF build tree.
segments = [Path('lab/release15/display/typing/cat-typing-c3.bin'),
            Path('lab/release15/pwm/build/pwm_breath.bin')]
for folder, app in [('thermal-led', 'temperature_led'), ('thermal-s3', 'temperature_led'),
                    ('release15/display/typing', 'cat_displays')]:
    segments.extend(Path('lab') / folder / 'build' / item for item in
                    ('bootloader/bootloader.bin', 'partition_table/partition-table.bin',
                     app + '.bin', 'flasher_args.json', 'flash_args'))
reviewed(root, segments, '90b252c160b8006b7652c1d5030463dd410b54006fbb8dbca12fe79153f90a61')

# The alternate runner uses a stock upstream Wasm and the exact probe images.
# Never copy its full build tree, Cargo files or the upstream source archive.
alternate = json.loads((root / 'tests/upstream/alternate/fixtures.json').read_text())
for name, digest in alternate.items():
    if not Path(name).is_relative_to('lab/upstream/alternate') or (root / name).resolve() != root / name:
        raise ValueError(name)
    checked(name, digest)

cube = Path('lab/upstream/cube')
images = json.loads((root / 'tests/upstream/cube/images.json').read_text())
images['thermal'] = json.loads((root / 'tests/upstream/cube/thermal.json').read_text())
for key, info in images.items():
    checked(cube / (key + '.bin'), info['sha256'])
# Freeze the two reviewed source trees, including project metadata, startup,
# link scripts and third-party notices. Never include IDE backups or build logs.
for folder, digest in {
    'project': '5e9414c0f97129e67875476570add8567fea9438ff827c69bf98918443c329e1',
    'f411-project': '10e75d21ba612ee31177d1c4f8017afbd7fee4f0dafe85fe0ea44a47a75d2f29',
}.items():
    tree = root / cube / folder
    files = [f for f in tree.rglob('*') if f.is_file()]
    if any(f.resolve() != f for f in files):
        raise ValueError('CubeMX 工程包含链接 ' + folder)
    reviewed(tree, (f.relative_to(tree) for f in files), digest)

# All inputs must come from a signed-off fixture manifest or a pinned debug Wasm.
resources = root / 'lab/debug-engines'
fixtures = ['f103', 'f429', 'c3', 's3', 'dual']
for index in ('families.json', 'machines.json'):
    fixtures.extend(json.loads((resources / index).read_text()))
    copy(resources / index, Path('lab/debug-engines') / index)
if len(set(fixtures)) != len(fixtures):
    raise ValueError('调试示例重名')
for fixture in fixtures:
    if not re.fullmatch('[a-z0-9]+(-[a-z0-9]+)*', fixture):
        raise ValueError(fixture)
    for suffix in ('.json', '.assets.json'):
        copy(resources / (fixture + suffix), Path('lab/debug-engines') / (fixture + suffix))
    for row in json.loads((resources / (fixture + '.assets.json')).read_text())['resources']:
        name = row['id']
        if (Path(name).name != name or (name in pins and pins[name] != row['sha256'])):
            raise ValueError(name)
        checked(Path('lab/debug-engines') / name, row['sha256'])
for name, digest in pins.items():
    if sha256((dest / 'lab/debug-engines' / name).read_bytes()).hexdigest() != digest:
        raise ValueError(name)
copy(source, 'plugin/Prelude-Engines.eext')
copy(root / 'tools/debug/README.md', 'README.md')
copy(root / 'tools/debug/README.md', 'tools/debug/README.md')
copy(root / 'kernel/families/ST-PIN-LICENSE.txt', 'licenses/stm/ST-PIN-LICENSE.txt')
copy(root / 'kernel/families/classic-hello-NOTICE.txt', 'licenses/esp/classic-hello-NOTICE.txt')
for name in machine_licenses:
    copy(root / 'kernel/machine' / name, Path('licenses/stm') / name)
copy(root / 'tools/debug/型号清单.md', '型号清单.md')
copy(root / 'tools/debug/型号清单.md', 'tools/debug/型号清单.md')
if (root / 'tools/debug/上游整机.md').is_file():
    copy(root / 'tools/debug/上游整机.md', '上游整机.md')
    copy(root / 'tools/debug/上游整机.md', 'tools/debug/上游整机.md')
with (dest / 'licenses/README.md').open('a') as f:
    f.write('''
## 调试开发版增补

- STM32 整机引擎及对照程序来自 [stm32-emu 固定版本](https://github.com/danish9661/stm32-emu/tree/f17ac92af57f3759c33c51e3f2dd080ded3f8971)。调度、引脚和调试对接代码位于 kernel/machine，SVD 用 pako 解压。许可见 stm/STM32-EMU-LICENSE.txt、stm/PAKO-LICENSE.txt。各型号的 SVD 和固件来源需在外发前单独复核。
- 两份 CubeMX 工程保留项目根目录、Drivers 和 runtime-notices 中的许可。编译工具链与运行库说明见 [CubeMX 工程来源](../tests/upstream/cube/README.md#来源和分发范围)。
- ESP32-P4 rev3 的启动样例来自 ESP-IDF v5.5.6 自带的 hello_world。各型号开关实验使用项目自编固件，SDK 版本和重编方式见 [ESP-IDF 实验](../tests/upstream/esp/README.md)。
- ESP 文件夹导入回归只附温控、双屏和 PWM 的必要镜像与清单。S3 仅替换应用的测试使用 s3-gpio.bin 中的应用段作为初始固件。原版上游对照 Wasm 按原摘要保留，可能含上游工具链的构建路径。
- F1 / F4 型号、封装与端口信息由 [ST 开放引脚数据](https://github.com/STMicroelectronics/STM32_open_pin_data) 转换，见 stm/ST-PIN-LICENSE.txt。GPIO 示例由本项目的 stm-probe.c 编译。
- ESP32、C5、C6、P4、S31 各自使用 [esp32sim 固定提交](https://github.com/mikroverk/esp32sim/tree/60e94fc398c7435fa393fff00d0f5fc1f31202f5) 中的解释器与预编译 hello_world 样例。前四种取自 web/wasm/fw/public，S31 取自 esp32s31/firmware。开发包对调度、调试访问做了适配，将引导、分区表与程序按地址合并。参见 esp/C3-LICENSE 和 esp/classic-hello-NOTICE.txt。
- 新增目标的 ROM ELF 取自 [Espressif esp-rom-elfs](https://github.com/espressif/esp-rom-elfs) 20260528。独立核对清单为 kernel/families/assets.json。随附许可不覆盖所有第三方固件依赖的转授权审查，外发前仍需核对各 ROM、固件、工具链运行库与对应源码。仅供本地验证。
''')
if args.screenshot:
    copy(args.screenshot, 'S3.png')
if args.guide_images:
    for image in ('example-blank', 'example-firmware', 'menu-top', 'la-library-drop', 'instrument-page', 'sc1-wave', 'la1-i2c', 'flash-reopened', 'stm-29'):
        copy(args.guide_images / (image + '.png'), 'screens/' + image + '.png')
    with (dest / 'README.md').open('a') as f:
        f.write('''
## Windows 操作图解

1. 打开空白 SimulIDE 页，选择[示例菜单](screens/example-blank.png)。等连线画好，选[主控面板里的温控灯固件](screens/example-firmware.png)。
2. 停机后从[顶部仪器菜单](screens/menu-top.png)选择仪器，也可以在[下方扩展库](screens/la-library-drop.png)双击器件。点画布放置一次，右键结束。
3. [按图接线](screens/instrument-page.png)。两台仪器各自接地，CH1、D0 接 SDA，CH2、D1 接 SCL。双击仪器，点顶部 ▶，开始单次采集。
4. 查看[示波器实测波形](screens/sc1-wave.png)。逻辑分析仪选 I²C 7 位，把 SDA 设为 D0，SCL 设为 D1。能看到 [0x44 的读写应答](screens/la1-i2c.png)。
5. [F103 例图](screens/stm-29.png)使用原理图转换后更换仿真主控的功能。先升到 30 ℃，再降到 29 ℃，此时灯仍亮。[关闭并重开后的主控面板](screens/flash-reopened.png)显示恢复的固件名。
''')
if args.projects:
    from projects import add_projects
    add_projects(args.projects, dest)
files = sorted(p for p in dest.rglob('*') if p.is_file())
for file in files:
    data = file.read_bytes()
    if any(marker in data for marker in (str(Path.home()).encode() + b'/', str(root).encode(),
                                         b'-----BEGIN ' + b'PRIVATE KEY-----')):
        raise ValueError(file.relative_to(dest))
checks = dest / 'checksums.sha256'
checks.write_text(''.join(f'{sha256(f.read_bytes()).hexdigest()}  {f.relative_to(dest).as_posix()}\n' for f in files))
with ZipFile(zip_path, 'x', ZIP_DEFLATED) as z:
    for file in [*files, checks]:
        z.write(file, file.relative_to(dest.parent))
dest.rename(output)
staging.cleanup()
print(sha256(zip_path.read_bytes()).hexdigest(), zip_path.name)
