"""Stage the full stm32-emu, with host boundaries rather than a CPU-only port."""
from pathlib import Path
import hashlib, os, shutil, subprocess, tarfile

here = Path(__file__).resolve().parent
root = here.parents[1]
lab = root/'lab/upstream'
archive = lab/'alternate/stm32.tgz'
commit = 'f17ac92af57f3759c33c51e3f2dd080ded3f8971'
if hashlib.sha256(archive.read_bytes()).hexdigest() != 'b57602100026376930772531a77039bde0c46a1556b6a9277fcd3c3896c99b09':
    raise ValueError('Expected https://codeload.github.com/danish9661/stm32-emu/tar.gz/' + commit)
stage = lab/'machine'
crate = stage/'stm32-periph-wasm'
prefix = 'stm32-emu-' + commit + '/'
with tarfile.open(archive) as tar:
    for entry in tar:
        if not entry.isfile() or not entry.name.startswith(prefix): continue
        path = entry.name[len(prefix):]
        if '..' in Path(path).parts: raise ValueError(path)
        if not (path.startswith(('stm32-periph-wasm/src/', 'site/vendor/stm32')) or path in (
             'stm32-periph-wasm/Cargo.toml', 'stm32-periph-wasm/Cargo.lock', 'LICENSE',
             'site/emulator.js', 'site/stm32f4.js', 'site/loaders.js')): continue
        dest = stage/path
        dest.parent.mkdir(parents=True, exist_ok=True)
        data = tar.extractfile(entry).read()
        if not dest.exists() or dest.read_bytes() != data: dest.write_bytes(data)

def patch(name, *edits, append=''):
    path = crate/'src'/name
    src = path.read_text()
    if name == 'peripherals/gpio.rs':
        if src.count('port_idr as u32') != 2: raise ValueError('Unexpected GPIO IDR dispatch')
        src = src.replace('port_idr as u32', 'self.prelude_idr(sys, port_idr)')
    for old, new in edits:
        if src.count(old) != 1: raise ValueError((name, old))
        src = src.replace(old, new)
    path.write_text(src+'\n'+append+'\n')

shutil.copyfile(here/'bridge.rs', crate/'src/prelude.rs')
# The stock runtime reset clears AFIO_F1_PRESENT after the SVD constructor
# has set it. Restore the actual family selected by the decoded SYSCFG.
patch('lib.rs', ('set_sys(sys);\n    system::reset_runtime_state();',
    '''let f1 = sys.p.syscfg.borrow().f1_layout();
    set_sys(sys);
    system::reset_runtime_state();
    system::afio_f1_set_present(f1);'''), append='mod prelude;')
# The stock fast interpreter may fuse across a debugger or electrical deadline.
# Publish one instruction at a time, using upstream's own live timer routing.
patch('cpu/mod.rs',
    ('let fused_n = if self.v8m', 'let fused_n = if true || self.v8m'),
    ('while done < budget {', 'while done < budget {\n            if done > 0 && crate::prelude::yield_now() { break; }'),
    ('let cross = (done >> 4).wrapping_sub(prev_done >> 4);', '''self.publish_cycles(done.wrapping_sub(prev_done) as u64);
            if crate::prelude::active_timers() { sys.advance_timers_for_idr(); }
            let cross = (done >> 4).wrapping_sub(prev_done >> 4);'''),
    ('self.publish_cycles(cross as u64 * 16);', ''),
    ('self.publish_cycles((done & 15) as u64);', ''))
patch('system.rs', ('TIM_PIN_WORDS[timer_num as usize].store(word, Ordering::Release);',
    '''if TIM_PIN_WORDS[timer_num as usize].swap(word, Ordering::AcqRel) != word {
            crate::prelude::timer(timer_num, word);
        }'''))
for module, flag in [('gpio', 1), ('rcc', 2), ('tim', 4)]:
    arg = '_sys' if module == 'rcc' else 'sys'
    method = f'fn write(&mut self, {arg}: &System, offset: u32, value: u32) {{'
    patch('peripherals/'+module+'.rs', (method,method+'\n        crate::prelude::mark('+str(flag)+');'),
          append=(here/'ports.rs').read_text() if module=='gpio' else '')
patch('peripherals/mod.rs', append=(here/'observe.rs').read_text())

bind = os.environ.get('WASM_BINDGEN',str(lab/'wasm-bindgen'))
if subprocess.check_output([bind,'--version']).strip()!=b'wasm-bindgen 0.2.126': raise ValueError(bind)
cargo = Path(os.environ.get('CARGO_HOME', Path.home()/'.cargo')).resolve()
remap = '\x1f'.join(['--remap-path-prefix='+str(root)+'=/source', '--remap-path-prefix='+str(cargo)+'=/cargo'])
env = dict(os.environ, CARGO_BUILD_JOBS='2', CARGO_ENCODED_RUSTFLAGS=remap)
subprocess.run(['cargo','build','--release','--locked','--offline','--target','wasm32-unknown-unknown'], cwd=crate, env=env, check=True)
subprocess.run([bind,'--target','web','--out-dir',stage/'glue',crate/'target/wasm32-unknown-unknown/release/stm32_periph_wasm.wasm'],check=True)
subprocess.run(['node',here/'vendor.mjs'],cwd=root,check=True)
