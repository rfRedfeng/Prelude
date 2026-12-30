"""Convert ST open pin data V3.0 MCU rows into bounded virtual GPIO profiles."""
from pathlib import Path
from hashlib import sha256
import re, sys, json, tarfile
from xml.etree import ElementTree

here = Path(__file__).resolve().parent
source = Path(sys.argv[1])
if sha256(source.read_bytes()).hexdigest() != 'd5176db72ee0afe75669ac4e5b039321e7d6f43ceebb33231070436fbdfb7cca':
    raise ValueError('Expected STMicroelectronics/STM32_open_pin_data archive, see README')
chips = {}
with tarfile.open(source) as tar:
    (here / 'ST-PIN-LICENSE.txt').write_bytes(tar.extractfile('STM32_open_pin_data-master/LICENSE').read())
    # Prefer a QFP then QFN when a model has several package options.
    # Keep the exact chosen package and bonded signal mask in the table.
    order = 'TUHJYFI'
    for entry in sorted(tar.getmembers(), key=lambda e: order.find(e.name[-6:-5]) % 100):
        if not re.search(r'/mcu/STM32F[14].*[TUHJYFI]x.xml$', entry.name):
            continue
        doc = ElementTree.fromstring(tar.extractfile(entry).read())
        name = doc.attrib['RefName']
        prefix, suffix = re.fullmatch(r'STM32(F\d{3}[A-Z])([A-Z0-9()-]+)[TUHJYFI]x', name).groups()
        codes = suffix.strip('()').split('-')
        ram = [int(item.text) for item in doc.findall('{*}Ram')]
        flash = [int(item.text) for item in doc.findall('{*}Flash')]
        if len(ram) == 1:
            ram *= len(codes)
        pins = {}
        for pin in doc.findall('{*}Pin'):
            match = re.match(r'^(P[ABC]\d+)', pin.attrib['Name'])
            if match:
                pins[match[1]] = pin.attrib['Position']
        if 'PA0' not in pins or 'PA5' not in pins:
            continue
        for part, kib, size in zip(codes, flash, ram, strict=True):
            code = (prefix + part).lower()
            if code in ('f103c8','f429ig') or code in chips:
                continue
            chips[code] = [kib, size, doc.attrib['Package'], pins['PA0'], pins['PA5'],
                           *[sum(1 << int(p[2:]) for p in pins if p[1] == bank) for bank in 'ABC']]
(here/'stm32.json').write_text('{\n'+',\n'.join(f'  "{k}": {json.dumps(v)}' for k,v in sorted(chips.items()))+'\n}\n')
print(len(chips), 'profiles', {f:sum(k.startswith(f) for k in chips) for f in ('f1','f4')}, sorted({v[1] for v in chips.values()}))
