"""Stage a pinned, offline ESP32-C3 or ESP32-S3 build. The downloaded upstream tree is never edited."""
from hashlib import sha256
from pathlib import Path
import argparse
import shutil
import subprocess
import tarfile

here = Path(__file__).resolve().parent
work = here.parents[1] / 'lab/c3-core'
source = work / 'core.tar.gz'
parser = argparse.ArgumentParser()
parser.add_argument('chip', choices=['c3', 's3'], nargs='?', default='c3')
parser.add_argument('--debug-dir', type=Path)
parser.add_argument('--flash-snapshot', action='store_true', help='Expose a copy of the running flash via the transfer buffer')
options = parser.parse_args()
chip = options.chip
debug_out = options.debug_dir.resolve() if options.debug_dir else work
stage = debug_out / ('build' if chip == 'c3' else 'build-s3')
revision = '60e94fc398c7435fa393fff00d0f5fc1f31202f5'
if not source.exists() or sha256(source.read_bytes()).hexdigest() != '5d555027bf8323d4ffae58dbc00f5fb5ba90c2836a9070a3776ebdde714cec0f':
    raise SystemExit('Expected ' + str(source) + ' from https://codeload.github.com/mikroverk/esp32sim/tar.gz/' + revision)
stage.mkdir(parents=True, exist_ok=True)
crates = ('emu-core', 'esp-periph', 'esp-soc', 'esp32c3', 'riscv-rv32', 'esp32s3', 'xtensa-lx7')
with tarfile.open(source) as archive:
    for member in archive:
        path = Path(member.name).relative_to('esp32sim-' + revision)
        if member.isfile() and (path.name == 'LICENSE' or path.parts[0] in crates):
            if '..' in path.parts:
                raise ValueError(path)
            dest = stage / path
            dest.parent.mkdir(exist_ok=True, parents=True)
            data = archive.extractfile(member).read()
            if not dest.exists() or dest.read_bytes() != data:
                dest.write_bytes(data)

# Keep upstream registers, TX/RX FIFOs and interrupt matrix. Route the start strobe
# before dispatch to the byte engine, including for unclaimed device addresses.
def patch(name, changes):
    file = stage / name
    data = file.read_text()
    for old, new in changes:
        if data.count(old) != 1:
            raise ValueError((file, old))
        data = data.replace(old, new)
    file.write_text(data)

# Preserve upstream RX FIFO, RX timeouts, clock divider and GPIO routing.
# The upstream console acknowledges TX immediately. UART1 instead drains
# through a bounded hardware FIFO as the scheduler finishes each stop bit.
patch('esp-periph/src/uart.rs', [
    ('pub struct Uart { pub tx_out:', 'pub struct Uart { pub wire: WireTx, pub tx_out:'),
    ('Uart { tx_out: Vec::new(),', 'Uart { wire: WireTx::default(), tx_out: Vec::new(),'),
    ('0x1c => 0xe000_c000 |', '''0x6c if self.wire.enabled => (self.wire.busy as u32) << 4,
            0x1c => 0xe000_c000 | ((self.wire.fifo.len() as u32) << 16) |'''),
    ('self.int_raw &= !v | INT_ALWAYS; self.refresh_rx_full();',
     'self.int_raw &= !v | if self.wire.enabled { 0 } else { INT_ALWAYS }; self.refresh_rx_full(); self.refresh_tx_empty();'),
    ('impl Device for Uart {', (here / 'uart.rs').read_text() + '\nimpl Device for Uart {'),
    ('    pub fn write(&mut self, off: u32, v: u32) {', '''    pub fn write(&mut self, off: u32, v: u32) {
        if self.wire.enabled {
            self.wire_write(off, v);
            if off == 0 { return; }
        }'''),
    ('                self.refresh_rx_full();\n            }\n            // UART_ID_REG',
     '                self.refresh_rx_full(); self.refresh_tx_empty();\n            }\n            // UART_ID_REG'),
])
for target in ('c3', 's3'):
    uart = 'Uart::new(UartLayout::' + target.upper() + ')'
    patch('esp32' + target + '/src/periph.rs', [
        ('uart: [' + uart + ', ' + uart, 'uart: [' + uart + ', ' + uart.replace('::new(', '::new_wire(')),
    ])
    patch('esp32' + target + '/src/bus.rs', [
        ('pub(crate) uart_busy: bool,', 'pub uart_busy: bool,'),
    ])

patch('esp-periph/src/i2c.rs', [
    ('    nack: bool,', '    pub nack: bool,\n    pub wire_busy: bool, pub wire_event: u32,'),
    ('expect_addr: false, nack: false,', 'expect_addr: false, nack: false, wire_busy: false, wire_event: 0,'),
    ('    tx: VecDeque<u8>,', '    pub tx: VecDeque<u8>,'),
    ('    rx: VecDeque<u8>,', '    pub rx: VecDeque<u8>,'),
    ('self.is_active() as u32', 'self.wire_busy as u32'),
    ('    pub fn reset(&mut self) {', '    pub fn reset(&mut self) { self.wire_busy = false; self.wire_event = 2;'),
    ('if reset { self.idle();', 'if reset { self.wire_busy = false; self.wire_event = 2; self.idle();'),
    ('if v & (1 << 5) != 0 { self.run(); }', '''if v & (1 << 5) != 0 && !self.wire_busy {
                    self.wire_busy = true; self.wire_event |= 1; self.nack = false;
                }'''),
    ('0x80 if $n == 8 => self.regs.write(off, v & !1),',
     '0x80 if $n == 8 => { self.regs.write(off, v); if v & 1 != 0 { self.wire_event |= 4; } },'),
    ('    fn op(&self) -> u32 {', '''    pub fn done(&mut self, i: usize) {
        if i < $n { self.program.cmd[i] |= 1 << 31; }
    }
    fn op(&self) -> u32 {'''),
    ('    fn run(&mut self) {', '    #[allow(dead_code)]\n    fn run(&mut self) {'),
])
patch('esp32c3/src/bus.rs', [
    ('    pub irq_dirty: bool,', '    pub irq_dirty: bool, pub pads_changed: bool,'),
    ('irq_dirty: true, ena_latency:', 'irq_dirty: true, pads_changed: false, ena_latency:'),
    # Polling firmware often writes the same OUT/ENABLE value on every pass.
    # Deliver real drive edges immediately, including W1TS and W1TC. Keep
    # mux, pull, matrix and open-drain writes observable even at constant OUT.
    ('        if drive != (self.periph.gpio.enable, self.periph.gpio.out) {',
     '''        if matches!(a & !0xfff, 0x6000_4000 | 0x6000_9000)
            && !matches!(a, 0x6000_4004 | 0x6000_4008 | 0x6000_400c | 0x6000_4020 | 0x6000_4024 | 0x6000_4028) {
            self.pads_changed = true;
        }
        if drive != (self.periph.gpio.enable, self.periph.gpio.out) {
            self.pads_changed = true;'''),
])
patch('esp32c3/src/soc.rs', [
    ('    fn cycles(&self) -> u64 { self.cycles }',
     '''    fn cycles(&self) -> u64 { self.cycles }
    fn take_host_event(&mut self) -> bool {
        self.pads_changed || self.periph.i2c.wire_event != 0 || self.periph.uart[1].wire.event != 0
    }'''),
])
# The upstream default board attaches unrelated devices. The schematic
# alone owns all external loads, I2C responders and GPIO inputs.
patch('esp32s3/src/bus.rs', [
    ('Box::new(crate::board::Atech14::new())', 'Box::new(crate::board::NoBoard)'),
    ('    pub cycles: u64,', '    pub cycles: u64, pub pads_changed: bool,'),
    ('uart_pins: false, cycles: 0,', 'uart_pins: false, cycles: 0, pads_changed: false,'),
    ('        if old_gpio_out != self.periph.gpio.out || old_gpio_enable != self.periph.gpio.enable {',
     '''        if matches!(a & !0xfff, 0x6000_4000 | 0x6000_9000)
            && !matches!(a, 0x6000_4004..=0x6000_4018 | 0x6000_4020..=0x6000_4034) {
            self.pads_changed = true;
        }
        if old_gpio_out != self.periph.gpio.out || old_gpio_enable != self.periph.gpio.enable {
            self.pads_changed = true;'''),
])
patch('esp32s3/src/soc.rs', [
    ('    fn cycles(&self) -> u64 { self.cycles }',
     '''    fn cycles(&self) -> u64 { self.cycles }
    fn take_host_event(&mut self) -> bool {
        self.pads_changed || self.periph.i2c.iter().any(|port| port.wire_event != 0) || self.periph.uart[1].wire.event != 0
    }'''),
])
# Share upstream's complete scheduling loop, including WFI, reset, interrupt
# refresh, budget accounting and host stops. Multiple independent C3 Wasm
# instances can prepare once, then run this same loop one cycle at a time.
patch('esp-soc/src/machine.rs', [
    ('''        let no_skip = self.probes.contains(Wants::NO_IDLE_SKIP);
        loop {
            // after any host event of the round:''',
     '''        let no_skip = self.probes.contains(Wants::NO_IDLE_SKIP);
        self.cosim_resume_cycle(target, quantum, blocks, no_skip)
    }

    #[inline(always)]
    pub fn cosim_resume_cycle(&mut self, target: u64, quantum: u64, blocks: bool, no_skip: bool) -> RunUntil {
        loop {
            // after any host event of the round:'''),
])
if chip == 's3':
    head = '    pub fn cosim_resume_cycle(&mut self, target: u64, quantum: u64, blocks: bool, no_skip: bool) -> RunUntil {'
    patch('esp-soc/src/machine.rs', [
        (head, head + '\n        if S::CORES == 2 { return self.cosim_smp(target, quantum); }'),
        ('    pub fn run_until_cycle(&mut self, target: u64) -> RunUntil {',
         (here / 'smp.rs').read_text() + '\n    pub fn run_until_cycle(&mut self, target: u64) -> RunUntil {'),
    ])
for filename in ('Cargo.toml', 'lib.rs'):
    shutil.copyfile(here / filename, stage / filename)
# Keep the original ABI and byte-for-byte fixture hashes for default builds.
if options.flash_snapshot or options.debug_dir:
    with (stage / 'lib.rs').open('a') as lib:
        lib.write('\n' + (here / 'flash.rs').read_text())
if options.debug_dir:
    shutil.copyfile(here / 'debug.rs', stage / 'debug.rs')
    with (stage / 'lib.rs').open('a') as lib:
        lib.write('\nmod debug;\n')
args = ['cargo', 'build', '--offline', '--release', '--target', 'wasm32-unknown-unknown']
if chip == 's3':
    args.extend(['--no-default-features', '--features', 's3'])
subprocess.run(args, cwd=stage, check=True)
wasm = stage / 'target/wasm32-unknown-unknown/release/cosim_c3.wasm'
shutil.copyfile(wasm, debug_out / (chip + '.wasm'))
print(sha256(wasm.read_bytes()).hexdigest(), wasm.name)
