"""Rebuild a CubeMX 6.14 F103C8 project and separate HAL probes. Never write the source project."""
from argparse import ArgumentParser
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
PLATFORMS = {
    'stock': (),
    'led': (),
    'dma': (),
    'uart': ('uart',),
    'tim3': ('tim', 'tim_ex'),
    'thermal': ('tim', 'tim_ex', 'uart'),
}
parser = ArgumentParser(description=__doc__)
parser.add_argument('project', type=Path, nargs='?', default=ROOT / 'lab/upstream/cube/project', help='Original project directory containing test.ioc, Core, Drivers, cmake')
parser.add_argument('--out', type=Path, default=ROOT / 'lab/upstream/cube/rebuild')
parser.add_argument('--kitten', type=Path, default=ROOT / 'examples/display/cat/kitten.h')
parser.add_argument('--hal', type=Path, default=None,
                    help='Official STM32F1xx_HAL_Driver v1.1.10 tree for USART1/TIM3')
parser.add_argument('--newlib', type=Path, help='Optional extracted Debian/Ubuntu newlib prefix, containing usr/include/newlib')
parser.add_argument('--variants', nargs='+', choices=PLATFORMS, default=list(PLATFORMS))
args = parser.parse_args()
project, out = args.project.resolve(), args.out.resolve()
driver = args.hal.resolve() if args.hal else project / 'Drivers/STM32F1xx_HAL_Driver'
if not args.hal and not (driver / 'Src/stm32f1xx_hal_tim.c').is_file():
    driver = ROOT / 'lab/stm32-f1/hal/driver'
if project == out or project in out.parents:
    parser.error('Choose a separate output directory')
out.mkdir(parents=True, exist_ok=True)
env = os.environ.copy()
path = ROOT / 'lab/stm32-f1/cross/usr/bin'
if path.is_dir() and not shutil.which('arm-none-eabi-gcc'):
    env['PATH'] = str(path) + os.pathsep + env['PATH']
if args.newlib:
    # Unpack newlib separately, no system installation and no change to Cube generated files.
    prefix = args.newlib.resolve() / 'usr'
    libs = prefix / 'lib/arm-none-eabi/newlib/thumb/v7-m/nofp'
    if not (libs / 'nano.specs').is_file():
        parser.error('Missing newlib-nano Cortex-M3 library')
    env['C_INCLUDE_PATH'] = env['CPLUS_INCLUDE_PATH'] = str(prefix / 'include/newlib')
    env['CFLAGS'] = env['CXXFLAGS'] = env['LDFLAGS'] = '-B"' + libs.as_posix() + '/"'
env['TMPDIR'] = str(out)


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def run(*cmd, log):
    subprocess.run(cmd, cwd=out, env=env, check=True, stdout=log, stderr=subprocess.STDOUT)


def add_probe(src, name):
    main = src / 'Core/Src/main.c'
    code = main.read_bytes()
    marker = b'/* USER CODE BEGIN 2 */'
    if code.count(marker) != 1:
        raise ValueError('Missing USER CODE BEGIN 2 block')
    if name == 'thermal':
        patch = b'  extern void thermal(void);\n  thermal();'
        shutil.copy2(HERE / 'probes/thermal.c', src / 'Core/Src/thermal.c')
        shutil.copy2(HERE / 'probes/tim3.c', src / 'Core/Inc/pwm.inc')
        shutil.copy2(args.kitten, src / 'Core/Inc/kitten.h')
        with (src / 'CMakeLists.txt').open('a') as cmake:
            cmake.write('\ntarget_sources(test PRIVATE Core/Src/thermal.c)\n')
    else:
        patch = (HERE / 'probes' / (name + '.c')).read_bytes()
    main.write_bytes(code.replace(marker, marker + b'\n' + patch))
    modules = PLATFORMS[name]
    if not modules:
        return
    hal = src / 'Drivers/STM32F1xx_HAL_Driver'
    if digest(hal / 'Src/stm32f1xx_hal.c') != digest(driver / 'Src/stm32f1xx_hal.c'):
        raise ValueError('HAL releases differ')
    for module in modules:
        stem = 'stm32f1xx_hal_' + module
        for subpath in ('Inc/' + stem + '.h', 'Src/' + stem + '.c'):
            shutil.copy2(driver / subpath, hal / subpath)
        with (src / 'CMakeLists.txt').open('a') as cmake:
            cmake.write('\ntarget_sources(STM32_Drivers PRIVATE Drivers/STM32F1xx_HAL_Driver/Src/' + stem + '.c)\n')
    with (src / 'CMakeLists.txt').open('a') as cmake:
        for module in modules:
            if not module.endswith('_ex'):
                cmake.write('target_compile_definitions(stm32cubemx INTERFACE HAL_' + module.upper() + '_MODULE_ENABLED)\n')


def build(name):
    src = out / (name + '-project')
    bld = out / (name + '-build')
    if src.exists() or bld.exists() or any((out / (name + ext)).exists() for ext in ('.bin', '.elf')):
        raise FileExistsError(f'Existing {name} build, choose a fresh --out')
    with tempfile.TemporaryDirectory(dir=out) as stage:
        clone = Path(stage) / 'copy'
        for f in ('Core', 'Drivers', 'cmake'):
            shutil.copytree(project / f, clone / f)
        for f in ('test.ioc', 'startup_stm32f103xb.s', 'STM32F103XX_FLASH.ld', 'CMakeLists.txt'):
            shutil.copy2(project / f, clone / f)
        if name != 'stock':
            add_probe(clone, name)
        clone.rename(src)
    with (out / (name + '.log')).open('w') as log:
        run('cmake', '-S', src, '-B', bld, '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release', log=log)
        run('cmake', '--build', bld, '--parallel', '4', log=log)
        elf = out / (name + '.elf')
        shutil.copy2(bld / 'test.elf', elf)
        run('arm-none-eabi-objcopy', '-O', 'binary', elf, name + '.bin', log=log)
    for ext, tool, arg in [('nm', 'nm', '-n'), ('dis', 'objdump', '-d')]:
        with (out / (name + '.' + ext)).open('w') as log:
            run('arm-none-eabi-' + tool, arg, elf, log=log)
    meta = {'case':name, 'chip':'STM32F103C8', 'modified': name != 'stock',
            'ioc': digest(src/'test.ioc'), 'main':digest(src/'Core/Src/main.c'),
            'sha256':digest(out/(name+'.bin'))}
    (out / (name + '.manifest.json')).write_text(json.dumps(meta, indent=2) + '\n')
    print(name, meta['sha256'], flush=True)


if 'Mcu.CPN=STM32F103C8T6' not in (project/'test.ioc').read_text():
    parser.error('Expected STM32F103C8T6 test.ioc')
for target in args.variants:
    build(target)
