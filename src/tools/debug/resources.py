"""Stage bounded, checksum-verified inputs for the local debugger and its tests."""
from hashlib import sha256
import json
from pathlib import Path
from shutil import copyfile

repo = Path(__file__).resolve().parents[2]
lab = repo / 'lab'
dest = lab / 'debug-engines'
pins = json.loads((repo / 'kernel/debug-assets.json').read_text())
paths = {
    'c3.rom': 'c3-core/c3.rom', 's3.rom': 'c3-core/s3.rom',
    'temperature-led-c3.bin': 'thermal-led/temperature-led-c3.bin',
    'temperature-led-s3.bin': 'thermal-s3/temperature-led-s3.bin',
    'tx.bin': 'c3-core/dual-gpio/tx.bin', 'rx.bin': 'c3-core/dual-gpio/rx.bin',
    'hal.bin': 'stm32-f1/hal/hal.bin', 'normal.bin': 'stm32-f4/normal.bin',
    'stm32f429.wasm': 'stm32-f4/stm32f429.wasm',
}
fixtures = {
    'f103': ('core/circuit/examples/thermal.json', 'examples/verification/thermal.assets.json'),
    'f429': ('examples/f429/circuit.json', 'lab/stm32-f4/normal.assets.json'),
    **{n: (f'tests/esp/{n}.json', f'tests/esp/{n}.assets.json') for n in ('c3', 's3', 'dual')},
}
for name, (circuit, manifest) in fixtures.items():
    data = json.loads((repo / manifest).read_text())
    for row in data['resources']:
        key = row['id']
        if key in pins:
            row['sha256'] = pins[key]
            src = dest / key
        else:
            src = lab / paths[key]
        if sha256(src.read_bytes()).hexdigest() != row['sha256']:
            raise ValueError(f'Unexpected debug input {key}')
        if src != dest / key:
            copyfile(src, dest / key)
    copyfile(repo / circuit, dest / f'{name}.json')
    (dest / f'{name}.assets.json').write_text(json.dumps(data, indent=2) + '\n')
