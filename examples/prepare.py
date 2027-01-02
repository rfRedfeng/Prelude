"""Validate portable EDA examples and optionally stage reproducible ESP-IDF images."""
import argparse
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
import sys
from zipfile import ZipFile

EXAMPLES = Path(__file__).resolve().parent
SRC = EXAMPLES.parent / 'src'
OUT = SRC / 'lab/prelude-examples'
PROJECTS = [
    ('01-Temperature-LED', 'temperature-led-c3.bin', 'thermal.bin', {'U1', 'U2', 'LED1'}),
    ('02-PWM-Instruments', 'pwm-layout-c3.bin', 'pwm-layout-c3.bin', {'U1', 'TH1', 'SW1', 'SW2', 'LED1', 'LA1', 'SC1'}),
    ('03-LCD-OLED', 'cat-typing-c3.bin', 'cat-typing-c3.bin', {'U1', 'LCD1', 'OLED1', 'LA1'}),
    ('04-Bus-Display', None, 'f429-bus-display.bin', {'U1', 'LX1', 'LX2', 'BP1', 'TH1', 'GY1', 'FL1', 'OLED1', 'MQ1', 'R7'}),
]


def check_project(path, refs):
    """Inspect links, sheet anchors and portability. Rendering needs the EDA client."""
    title = path.stem
    with ZipFile(path) as z:
        data_file = title + '.epru'
        if sorted(z.namelist()) != [data_file, 'project2.json']:
            raise ValueError(f'{title} 缺少工程数据或含有额外文件')
        meta = z.read('project2.json').decode()
        if json.loads(meta)['title'] != title:
            raise ValueError(f'{title} 工程命名不一致')
        body = z.read(data_file).decode()
    if re.search(r'(?i)file://|/home/|/Users/|/mnt/[a-z]/|[a-z]:\\\\|[a-z]:/(?!/)|\.bin\b|extend_lib_EDA-Cosim', meta + body):
        raise ValueError(f'{title} 含旧库引用、固件文件名或本机路径')
    if re.search(r'EDA-Cosim-|cosim\.(?:com|mqtt)-uart\.v1|Cosim (?:Device|Instrument|Library|Port|Demo Owner)|"LA1-v1"|"SC1-v1"', body):
        raise ValueError(f'{title} 仍含未发布旧版器件标识')
    docs, ids, attrs = {}, defaultdict(set), defaultdict(dict)
    for line in body.splitlines():
        h, v = map(json.loads, line.removesuffix('|').split('||', 1))
        if h['type'] == 'DOCHEAD':
            owner, kind = v['uuid'], v['docType']
            if owner in docs or v.get('user'):
                raise ValueError(f'{title} 文档标识冲突或残留用户信息')
            docs[owner] = kind
        if h['type'] in ('COMPONENT', 'WIRE'):
            ids[owner].add(h['id'])
        if h['type'] == 'ATTR' and kind == 'SCH_PAGE':
            attrs[v['parentId']][v['key']] = v['value']
    if any(kind.startswith('SIMULATION') for kind in docs.values()) or 'CosimPageV2' in body:
        raise ValueError(f'{title} 只允许普通原理图')
    page, = [k for k, kind in docs.items() if kind == 'SCH_PAGE']
    parent, = [k for k, kind in docs.items() if kind == 'SCH']
    if f'"schematic":"{parent}"' not in body or not ids[page]:
        raise ValueError(f'{title} 原理图与图页关系不完整')
    if not refs <= {a.get('Designator') for a in attrs.values()}:
        raise ValueError(f'{title} 缺少实验所需器件')
    for a in attrs.values():
        if 'Prelude Library' in a:
            if 'Sim Model' in a or 'SimulIDE Params' in a:
                raise ValueError(f'{title} 扩展器件仍绑定旧探针模型')
            if not (a.get('Prelude Device') or a.get('Prelude Instrument')):
                raise ValueError(f'{title} 缺少 Prelude 器件标识')
        for field, kind in [('Device', 'DEVICE'), ('Symbol', 'SYMBOL')]:
            if a.get(field) and docs.get(a[field]) != kind:
                raise ValueError(f'{title} 工程库缺少 {field}')
    if title == 'Prelude-01':
        if not {'R1', 'R2', 'R3', 'C1', 'C2'} <= {a.get('Designator') for a in attrs.values()}:
            raise ValueError('温控电路缺少阻容器件')
    elif title == 'Prelude-04':
        models = {a['Designator']: a.get('Prelude Device') for a in attrs.values() if a.get('Designator')}
        if ('extend_lib_Prelude' not in body or models['U1'] != 'st.stm32f429ig.virtual.v1'
                or models['MQ1'] != 'prelude.mqtt-uart.v1' or models['OLED1'] != 'oled.ssd1306-i2c'):
            raise ValueError(f'{title} 缺少 F429、OLED 或 MQTT 模型')
    elif 'extend_lib_Prelude' not in body or not any(a.get('Prelude Device') == 'espressif.c3-wroom-02-n4.rev1' for a in attrs.values()):
        raise ValueError(f'{title} 缺少 Prelude 器件来源或主控标记')
    print(f'{title} 工程结构通过，原理图含 {len(ids[page])} 个器件和连线图元')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--build', action='store_true', help='用已激活的 ESP-IDF 5.5.6 重建并核验前三份 C3 固件，第四例使用独立 Arm 构建')
    group.add_argument('--verify', action='store_true', help='仅核验现有构建输入和工程')
    args = parser.parse_args()
    version = 'v' + json.loads((SRC / 'extension/extension.json').read_text('utf-8'))['version']
    hashes = {p: digest for digest, p in (line.split(maxsplit=1) for line in
              (SRC / 'REBUILD-INPUTS.sha256').read_text('utf-8').splitlines() if line.strip())}
    staged = {}
    for directory, image, dest, refs in PROJECTS:
        project = EXAMPLES / directory
        fw = project / 'firmware'
        check_project(project / f'Prelude-{directory[:2]}.epro2', refs)
        if (fw / 'version.txt').read_text('utf-8').strip() != version:
            raise ValueError(f'{directory} 固件版本与扩展不符')
        digest = hashes['lab/prelude-examples/' + dest]
        if args.build and image is None:
            continue  # The standalone Arm build uses firmware/build.sh. --verify checks all four.
        if args.build:
            subprocess.run([sys.executable, 'build.py'], cwd=fw, check=True)
        if args.build or args.verify:
            data = ((fw / 'build' / image) if args.build else (OUT / dest)).read_bytes()
            if sha256(data).hexdigest() != digest or version.encode() + b'\0' not in data:
                raise ValueError(f'{dest} 摘要或版本不一致，请核对编译器与输入源码')
            staged[dest] = data
            print(digest, dest)
    if args.build:
        OUT.mkdir(parents=True, exist_ok=True)
        for name, data in staged.items():
            (OUT / name).write_bytes(data)


if __name__ == '__main__':
    main()
