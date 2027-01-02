"""Build chip-specific interpreters and matching lab images, never alias another SoC."""
from pathlib import Path
import hashlib, shutil, subprocess, os, sys, tarfile
from esp_pads import patch
from spi_patch import bridge, extra, c5
here=Path(__file__).resolve().parent
lab=here.parents[1]/'lab'
out=lab/'debug-engines'
src=lab/'c3-core/core.tar.gz'
sdk=Path(os.environ.get('ESP_ROM_DIR', Path.home()/'.espressif/tools/esp-rom-elfs/20260528'))
configs={
 'c6': ('esp32c6','C6','sram',0x40800000,0,0),
 'classic': ('esp32','Esp32','dram',0x3ffadafc,300,0x1000),
 'c5': ('esp32c5','C5','sram',0x40800000,100,0x2000),
 'p4': ('esp32p4','P4','l2mem',0x4ff00000,0,0x2000),
 'p4rev3': ('esp32p4','P4Rev3','l2mem',0x4ff00000,300,0x2000),
 's31': ('esp32s31','S31','inner.sram',0x2f000000,0,0x2000),
}
if hashlib.sha256(src.read_bytes()).hexdigest()!='5d555027bf8323d4ffae58dbc00f5fb5ba90c2836a9070a3776ebdde714cec0f':
    raise ValueError('esp32sim source differs')
stage=out/'esp-build'
stage.mkdir(parents=True,exist_ok=True)
crates={'emu-core','esp-periph','esp-soc','riscv-rv32','xtensa-lx7',*(v[0] for v in configs.values())}
with tarfile.open(src) as tar:
    for member in tar:
        path=Path(member.name).relative_to('esp32sim-60e94fc398c7435fa393fff00d0f5fc1f31202f5')
        if member.isfile() and path.parts[0] in crates and path.parts[1] in ('src','Cargo.toml'):
            raw=patch(path, tar.extractfile(member).read())
            if path.suffix == ".rs": raw = extra(str(path), bridge(str(path), raw.decode())).encode()
            if str(path)=='esp-soc/src/machine.rs':
                hook=b'        let no_skip = self.probes.contains(Wants::NO_IDLE_SKIP);\n        loop {\n            // after any host event'
                assert raw.count(hook)==1
                raw=raw.replace(hook,b'        if S::CORES == 2 { return self.cosim_smp(target, quantum); }\n'+hook)
                start=b'    pub fn run_until_cycle(&mut self, target: u64) -> RunUntil {'
                raw=raw.replace(start,(here/'cpu/smp.rs').read_bytes().replace(b'let now = self.bus.cycles();',b'let now = self.run_steps;')+b'\n'+start)
            if str(path)=='esp32s31/src/bus.rs':
                raw=raw.replace(b'    sram: Vec<u8>, lp:', b'    pub sram: Vec<u8>, lp:')
            f=stage/path
            f.parent.mkdir(exist_ok=True,parents=True)
            if not f.is_file() or f.read_bytes()!=raw: f.write_bytes(raw)
        if member.isfile() and member.name.endswith(('-hello_world.bin', '-hello-bootloader.bin', '-hello-ptable.bin')):
            if str(path.parent) in ('web/wasm/fw/public','esp32s31/firmware'):
                (stage/path.name).write_bytes(tar.extractfile(member).read())
c5(stage)
from wire_patch import prepare, wire
prepare(stage)
from uart_dma import patch as install_uart_dma
for chip in sorted({v[0] for v in configs.values()}):
    install_uart_dma(stage, chip)
for key in (sys.argv[1:] or configs):
    crate,soc,region,base,rev,boot=configs[key]
    config=(here/'cpu/Cargo.toml').read_text().split('[features]')[0].replace('cosim-c3','esp-debug')
    config+='[dependencies]\nesp-soc = {path="esp-soc"}\nselected = {path="'+crate+'",package="'+crate+'"}\n'
    config+='[profile.release]\nopt-level=3\nstrip=true\npanic="abort"\n'
    (stage/'Cargo.toml').write_text(config)
    template=(here/'esp.rs.in').read_text()
    template += wire(here,key)
    if key in ("c5","c6","p4","p4rev3"): template += (here/"spi.rs").read_text()
    if key == "s31": template += (here/"spi.rs").read_text().replace("periph.spi2","inner.spi2")
    if key == "classic": template += (here/"spi.rs").read_text().replace("periph.spi2","periph.spi[0]").replace("0x10), spi.read(0x1c), spi.read(0xc), spi.read(0x20), spi.read(0x14), spi.read(0x18), spi.read(0x1c), 0", "0x1c), spi.read(0x28), spi.read(0x18), spi.read(0x34), spi.read(0x20), spi.read(0x24), spi.read(0x2c), 1")
    if key=='p4rev3':
        # Upstream selects the ISA, interrupt layout and efuse revision at compile time.
        template=template.replace('use selected::{Machine, soc::@SOC@ as Chip};',
            'use selected::soc::@SOC@ as Chip; type Machine = esp_soc::Machine<Chip>;')
        template=template.replace('selected::machine(', 'selected::machine_rev::<selected::RevGe3>(')
    (stage/'lib.rs').write_text(template.replace('@SOC@',soc).replace('@REGION@',region)
        .replace('@BASE@',hex(base)).replace('@COUNTER@','insn_count' if key=='classic' else 'retired_count'))
    args=['cargo','rustc','--offline','--release','--target','wasm32-unknown-unknown','--','--check-cfg=cfg(xtensa)','--check-cfg=cfg(s31)']
    if key=='s31': args+=['--cfg','s31']
    if key=='classic': args+=['--cfg','xtensa']
    subprocess.run(args,cwd=stage,check=True)
    shutil.copyfile(stage/'target/wasm32-unknown-unknown/release/esp_debug.wasm',out/(key+'.wasm'))
    shutil.copyfile(sdk/f'{crate}_rev{rev}_rom.elf',out/(key+'.rom'))
    if key=='p4rev3':
        # This revision has no precompiled hello_world in the upstream archive.
        generated=lab/'upstream/esp/p4rev3-hello.bin'
        if generated.is_file():
            shutil.copyfile(generated,out/'p4rev3.bin')
        elif not (out/'p4rev3.bin').is_file():
            raise FileNotFoundError('Build ESP-IDF hello_world first: bash tests/upstream/esp/build.sh p4rev3-hello')
        continue
    image=bytearray()
    for at,part in [(boot,'-bootloader'),(0x8000,'-ptable'),(0x10000,'_world')]:
        assert at>=len(image)
        image.extend(b'\xff'*(at-len(image)))
        image.extend((stage/f'{key}-hello{part}.bin').read_bytes())
    (out/(key+'.bin')).write_bytes(image)
    print(key,'app id',int.from_bytes(image[0x1000c:0x1000e],'little'),flush=True)
