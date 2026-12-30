"""Use the same pinned Thumb interpreter with the selected SRAM size and DSP mode."""
import json, os, subprocess, runpy, sys, tempfile
from pathlib import Path

here = Path(__file__).resolve().parent
lab = here.parents[1]/'lab'
out = lab/'debug-engines'
out.mkdir(parents=True, exist_ok=True)
base = here.parent/'stm32f4/cpu'
build = runpy.run_path(str(base/'build.py'))
once = build['once']
source = (base/'cpu.rs').read_text()
source = once(source, 'const FLASH_SIZE: usize = 1024 * 1024;', 'const FLASH_SIZE: usize = 2 * 1024 * 1024;')
source = once(source, 'const TOP: u32 = SRAM + 192 * 1024;', '')
source = once(source, 'pub fn boot(n: usize) {', '''pub fn boot_family(n: usize, size: usize, m4: u32) {
    if !(4096..=327680).contains(&size) { reject(1, size as u32); return; }''')
source = once(source, 'FlatMemory::new(n, (TOP - SRAM) as usize)', 'FlatMemory::new(n, size)')
source = once(source, 'let mut cpu = Cpu::new(sp, pc);', 'let mut cpu = Cpu::new(sp, pc); cpu.dsp = m4 != 0;')
source = source.replace('TOP', '(SRAM + mem.ram.len() as u32)')
build['build'](out, source, 'stm-family.wasm')

if '--core-only' in sys.argv:
    sys.exit()
compiler = 'arm-none-eabi-'
local = lab/'stm32-f1/cross/usr/bin'
if local.is_dir():
    os.environ['PATH'] = str(local)+os.pathsep+os.environ['PATH']
with tempfile.TemporaryDirectory(dir=out) as stage:
    for code, (flash, ram, *_) in json.loads((here/'stm32.json').read_text()).items():
        f1 = code.startswith('f1')
        args = ['-mcpu=cortex-m3','-DF1'] if f1 else ['-mcpu=cortex-m4','-mfloat-abi=soft']
        tag = int(code,36)
        subprocess.run([compiler+'gcc','-mthumb','-ffreestanding','-Os','-nostdlib',*args,
            '-Wl,--build-id=none',f'-Wl,--defsym=ram_bytes={ram*1024}',f'-Wl,--defsym=flash_bytes={flash*1024}',
            '-DMODEL='+str(tag),'-T',here/'stm-probe.ld',here/'stm-probe.c','-o','probe.elf'],cwd=stage,check=True)
        subprocess.run([compiler+'objcopy','-O','binary','probe.elf',out/(code+'.bin')],cwd=stage,check=True)
