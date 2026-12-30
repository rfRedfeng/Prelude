"""Build only the pinned MIT Cortex-M3 interpreter, leaving upstream untouched."""
from pathlib import Path
import argparse, hashlib, os, shutil, subprocess, tarfile

here = Path(__file__).resolve().parent
lab = here.parents[2] / 'lab'
out = lab / 'stm32-f1' / 'hal'
parser = argparse.ArgumentParser()
parser.add_argument('--debug-dir', type=Path)
parser.add_argument('--output-dir', type=Path)
parser.add_argument('--variants', action='store_true')
args = parser.parse_args()
debug = args.debug_dir
dest = (debug or args.output_dir or out).resolve()
stage = dest / ('build-f103' if debug else 'build')
(stage / 'cpu').mkdir(parents=True, exist_ok=True)
archive = out / 'core.tgz'
if hashlib.sha256(archive.read_bytes()).hexdigest() != 'e58d1181e619064a68007fe6a70fff32ad1cc52c6b7c569f85054d8bc371798e':
    raise ValueError('STM32F1-emulator revision 1ac029b74482a3dd74ccddd6b42fd2a18dc96741 required')
with tarfile.open(archive) as tar:
    for entry in tar:
        name = entry.name.split('/', 1)[-1]
        if name == 'LICENSE':
            (dest / 'STM32-LICENSE').write_bytes(tar.extractfile(entry).read())
        if name not in ['src/cpu/' + f + '.rs' for f in ('mem','mod','regs','thumb')]:
            continue
        code = tar.extractfile(entry).read().decode()
        if name.endswith('thumb.rs'):
            code = code.replace('#[inline(always)]\n#[inline(always)]', '#[inline(always)]')
            # A fused pair/triple can cross the one-tick deadline.
            i = code.index('fn fusion_live() -> bool {')
            j = code.index('\n}', i)
            code = code[:i] + 'fn fusion_live() -> bool { false' + code[j:]
        (stage / name[4:]).write_text(code)
shutil.copyfile(here / 'cpu.rs', stage / 'main.rs')
if debug:
    shutil.copyfile(here / 'debug.rs', stage / 'debug.rs')
rustc = os.getenv('RUSTC') or shutil.which('rustc') or next((lab / 'c3-core/rustup/toolchains').glob('stable-*/bin/rustc'))
variant = args.variants
if variant:
    subprocess.run(["patch", "--batch", "--fuzz=0", "main.rs", str(here / "density.patch")], cwd=stage, check=True)
name = 'stm32f1-density.wasm' if variant else 'stm32f103.wasm'
subprocess.run([rustc, *(['--cfg', 'variants'] if variant else []), '--edition=2021', '--target=wasm32-unknown-unknown', '--crate-type=cdylib',
                '-Copt-level=3','-Cpanic=abort', '-Cstrip=symbols', '--remap-path-prefix', f'{stage}=src',
                *(['--cfg', 'cosim_debug'] if debug else []), 'main.rs', '-o', dest / name], cwd=stage, check=True)
