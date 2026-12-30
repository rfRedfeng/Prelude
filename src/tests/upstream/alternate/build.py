"""Build small independent test programs for every chip in the pinned upstream manifest."""
from pathlib import Path
from xml.etree import ElementTree as ET
import binascii
import hashlib
import json
import os
import re
import subprocess
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
LAB = HERE.parents[2] / 'lab'
OUT = LAB / 'upstream/alternate'
UP = OUT / 'up'
PROBES = OUT / 'probes'
REV = 'f17ac92af57f3759c33c51e3f2dd080ded3f8971'
DIGEST = 'b57602100026376930772531a77039bde0c46a1556b6a9277fcd3c3896c99b09'
ARCHIVE = Path(os.environ.get('STM32_EMU_ARCHIVE', OUT / 'stm32.tgz'))


def extract():
    with ARCHIVE.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != DIGEST:
            raise ValueError('Expected stm32-emu source archive ' + REV)
    with tarfile.open(ARCHIVE, 'r|gz') as tar:
        for entry in tar:
            if not entry.isfile():
                continue
            key = Path(entry.name).relative_to('stm32-emu-' + REV)
            if '..' in key.parts:
                raise ValueError(key)
            if not (str(key) in {'LICENSE', 'package.json', 'site/emulator.js', 'site/loaders.js',
                                  'site/stm32f4.js', 'site/vendor/stm32_periph_wasm_bg.wasm',
                                  'site/vendor/stm32_periph_wasm.js', 'site/vendor/package.json'}
                    or (str(key.parent) == 'site/vendor' and key.suffix == '.svd')
                    or (str(key.parent) in {'firmware/gap10_dma', 'firmware/tim_deadtime_test'}
                        and key.name in {key.parent.name + '.bin', 'main.c', 'startup.c'})):
                continue
            dest = UP / key
            dest.parent.mkdir(parents=True, exist_ok=True)
            data = tar.extractfile(entry).read()
            if not dest.exists() or dest.read_bytes() != data:
                dest.write_bytes(data)


def gpio_registers(svd, port='A'):
    # Fixed ST files. Parse only the GPIO bank, RCC and CPU fragments; the full
    # N6 document contains over 20 MB of mostly unrelated device definitions.
    src = svd.read_bytes()
    def part(name):
        match = re.search(rb'<peripheral\b[^>]*>\s*<name>' + name + rb'</name>', src)
        if not match:
            raise ValueError((svd, name))
        return ET.fromstring(src[match.start():src.index(b'</peripheral>', match.end()) + 13])
    cpu = ET.fromstring(src[src.index(b'<cpu>'):src.index(b'</cpu>') + 6]).findtext('name')
    gpio, rcc = part(b'GPIO' + port.encode()), part(b'RCC')
    layout = part(gpio.get('derivedFrom').encode()) if 'derivedFrom' in gpio.attrib else gpio
    def address(group, reg):
        return int(group.findtext('baseAddress'), 0) + int(reg.findtext('addressOffset'), 0)
    regs = {r.findtext('name').split('_')[-1]: address(gpio, r) for r in layout.findall('.//register')}
    clock, bit = next((address(rcc, reg), int(field.findtext('bitOffset')))
                      for reg in rcc.findall('.//register') for field in reg.findall('.//field')
                      if field.findtext('name') in ('IOP' + port + 'EN', 'GPIO' + port + 'EN'))
    values = dict(PORT_CLOCK=clock, CLOCK_MASK=1 << bit, IN_PORT=regs['IDR'], OUT_PORT=regs['ODR'])
    if 'CRL' in regs:
        values.update(MODE=regs['CRL'], F1=1)
    else:
        values.update(MODE=regs['MODER'])
        if port == 'B':
            values.update(TYPE=regs['OTYPER'], PULL=regs['PUPDR'])
    return 'cortex-m' + cpu[2:].replace('+', 'plus'), values


def build():
    PROBES.mkdir(exist_ok=True, parents=True)
    od = OUT / 'open-drain'
    od.mkdir(exist_ok=True)
    local = LAB / 'stm32-f1/cross/usr/bin'
    if local.is_dir():
        os.environ['PATH'] = str(local) + os.pathsep + os.environ['PATH']
    table = json.loads(subprocess.check_output([
        'node', '--input-type=module', '-e',
        "import { CHIPS } from './site/stm32f4.js'; console.log(JSON.stringify(CHIPS))"
    ], cwd=UP))
    assert len(table) == 54
    manifest = {}
    with tempfile.TemporaryDirectory(dir=OUT) as temp:
        os.environ['TMPDIR'] = temp
        def compile_guest(source, defines, path):
            subprocess.run(['arm-none-eabi-gcc', '-mcpu=' + cpu, '-mthumb', '-mfloat-abi=soft',
                            '-ffreestanding', '-nostdlib', '-Os', '-Wl,--build-id=none',
                            *[f'-Wl,--defsym={k}={v}' for k, v in limits.items()],
                            *[f'-D{k}={v}U' for k, v in defines.items()], f'-DTAG={tag}U',
                            '-T', HERE / 'probe.ld', HERE / source, '-o', 'probe.elf'], cwd=temp, check=True)
            subprocess.run(['arm-none-eabi-objcopy', '-O', 'binary', 'probe.elf', 'probe.bin'],
                           cwd=temp, check=True)
            image = Path(temp) / 'probe.bin'
            if not path.exists() or image.read_bytes() != path.read_bytes():
                image.replace(path)

        for name, info in table.items():
            cpu, regs = gpio_registers(UP / 'site/vendor' / info['svd'])
            tag = binascii.crc32(name.encode())
            ram = info['extraRam'][0] if name == 'stm32n657x0' else dict(addr=0x20000000, size=info['ram_size'])
            limits = dict(flash_start=info.get('flashBase', 0x08000000), flash_bytes=info['flash_size'],
                          ram_start=ram['addr'], ram_bytes=ram['size'])
            dest = PROBES / (name + '.bin')
            compile_guest('probe.c', regs, dest)
            _, pb = gpio_registers(UP / 'site/vendor' / info['svd'], 'B')
            compile_guest('open-drain.c', pb, od / (name + '.bin'))
            cfgr = {'stm32f103c8': 0x40021004, 'stm32f407': 0x40023808}.get(name)
            if cfgr is not None:
                compile_guest('clock.c', {'CLOCK_CONFIG': cfgr}, OUT / ('clock-' + name + '.bin'))
            manifest[name] = dict(cpu=cpu, tag=tag, registers=regs, **limits,
                                  sha256=hashlib.sha256(dest.read_bytes()).hexdigest())
    assert len({m['sha256'] for m in manifest.values()}) == len(table)
    (PROBES / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    (PROBES / 'index.json').write_text(json.dumps({name: m['tag'] for name, m in manifest.items()}, indent=2) + '\n')
    print(len(table), 'targets, two probes each and two clock binaries')


if __name__ == '__main__':
    extract()
    build()
