//! One SoC per Wasm instance. No sockets, filesystem or host wall clock.
//! MMIO layout and signal numbers per ESP-IDF v5.5.6, esp32c3/esp32s3 i2c_reg.h,
//! gpio_sig_map.h, gpio_reg.h, io_mux_reg.h and uart_reg.h.
use esp_soc::{pins::ChipPins, RunUntil, SocBus};
#[cfg(not(feature = "s3"))]
use esp32c3::Machine;
#[cfg(feature = "s3")]
use esp32s3::Machine;
#[cfg(feature = "s3")]
const CHIP: (ChipPins, u32, u8) = (ChipPins::S3, 90, 49);
#[cfg(not(feature = "s3"))]
const CHIP: (ChipPins, u32, u8) = (ChipPins::C3, 54, 22);

macro_rules! port {
    ($m:expr) => {{
        #[cfg(feature = "s3")]
        { &mut $m.bus.periph.i2c[0] }
        #[cfg(not(feature = "s3"))]
        { &mut $m.bus.periph.i2c }
    }};
}
use std::cell::RefCell;

thread_local! {
    static CORE: RefCell<Option<Machine>> = const { RefCell::new(None) };
    static BUF: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}
fn with<T>(f: impl FnOnce(&mut Machine) -> T) -> T {
    CORE.with_borrow_mut(|c| f(c.as_mut().unwrap()))
}

#[no_mangle]
pub extern "C" fn buffer(n: usize) -> *mut u8 {
    BUF.with_borrow_mut(|b| {
        if n != 0 { b.resize(n, 0); }
        b.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn load(flash_mb: usize) -> usize {
    BUF.with_borrow_mut(|b| {
        let result = if flash_mb != 0 {
            let bytes = flash_mb << 20;
            #[cfg(feature = "s3")]
            let mut m = esp32s3::machine([0x02, 0, 0, 0, 0, 1]);
            #[cfg(not(feature = "s3"))]
            let mut m = esp32c3::machine([0x02, 0, 0, 0, 0, 1], bytes);
            m.bus.set_flash_size(bytes);
            m.console.capture = true;
            let result = m.load_rom(b);
            CORE.with_borrow_mut(|core| *core = Some(m));
            result
        } else {
            with(|m| {
                m.write_flash(0, b)?;
                m.boot_rom();
                Ok(())
            })
        };
        b.clear();
        if let Err(message) = result { b.extend_from_slice(message.as_bytes()); }
        b.len()
    })
}
#[no_mangle]
pub extern "C" fn now() -> f64 { with(|m| m.bus.cycles as f64) }

fn take_events(m: &mut Machine, outcome: RunUntil) -> u32 {
    let uart = std::mem::take(&mut m.bus.periph.uart[1].wire.event);
    if m.bus.pads_changed || uart & 2 != 0 {
        // Recompute matrix fan-out on route/config writes, never per pad
        // per sample. The S3 direct IO_MUX route is handled upstream too.
        let p = &mut m.bus.periph;
        let route = p.uart_route(1);
        let u = &mut p.uart[1];
        let clock = u.clock_config();
        u.wire.tx_pins = if clock & (1 << 24) != 0 { route.tx_pins } else { 0 };
        u.wire.rx_pin = route.rx_pin.filter(|_| clock & (1 << 25) != 0);
    }
    let flags = port!(m).wire_event | ((m.bus.pads_changed as u32) << 3) | (uart << 6);
    m.bus.pads_changed = false;
    port!(m).wire_event = 0;
    // No silent success for a peripheral that has no wire adapter.
    #[cfg(feature = "s3")]
    if m.bus.periph.i2c[1].wire_event & 1 != 0 { return 32; }
    #[cfg(feature = "s3")]
    { m.bus.periph.i2c[1].wire_event = 0; }
    match outcome {
        RunUntil::Yield | RunUntil::Reached => flags,
        _ => 16,
    }
}

#[no_mangle]
pub extern "C" fn run(target: f64) -> u32 {
    with(|m| {
        let outcome = m.run_until_cycle(target as u64);
        take_events(m, outcome)
    })
}

// Immediately after run(now), the stub and probe filters are current.
// There are no external hooks or instruction probes in this adapter. A
// different MCU can change a pad during any cycle, even in a busy loop.
#[no_mangle]
pub extern "C" fn tick_one() -> u32 {
    with(|m| {
        let next = m.bus.cycles + 1;
        let outcome = m.cosim_resume_cycle(next, 1, true, false);
        if m.bus.cycles != next { return 16; }
        take_events(m, outcome)
    })
}
#[no_mangle]
pub extern "C" fn console() -> usize {
    with(|m| {
        m.drain_console();
        BUF.with_borrow_mut(|b| {
            b.clear();
            b.append(&mut m.console.uart0);
            m.console.all.clear();
            b.len()
        })
    })
}

#[no_mangle]
pub extern "C" fn uart1_baud() -> i32 {
    with(|m| {
        let p = &mut m.bus.periph;
        let Some(rate) = p.uart_route(1).baud else { return 0; };
        let u = &mut p.uart[1];
        if u.clock_config() & (1 << 22) == 0 { return 0; }
        // CONF0: reject parity, different lengths, loopback and inversion.
        if u.read(0x20) & (0x3e | 1 << 14 | 1 << 19 | 1 << 22) != 0x1c { return -1; }
        rate as i32
    })
}
#[no_mangle]
pub extern "C" fn uart1_input_pin() -> i32 {
    with(|m| m.bus.periph.uart[1].wire.rx_pin.map_or(-1, i32::from))
}
#[no_mangle]
pub extern "C" fn uart1_shift() -> i32 {
    with(|m| {
        let next = m.bus.periph.uart[1].wire_shift();
        m.sync_irq();
        next
    })
}
#[no_mangle]
pub extern "C" fn uart1_sample(byte: i32) {
    with(|m| {
        let uart = &mut m.bus.periph.uart[1];
        uart.wire_rx_sample(byte);
        m.bus.uart_busy |= uart.needs_time();
        m.sync_irq();
    });
}
#[no_mangle]
pub extern "C" fn reg(offset: u32) -> u32 { with(|m| port!(m).read(offset)) }
#[no_mangle]
pub extern "C" fn tx() -> i32 {
    with(|m| port!(m).tx.pop_front().map_or(-1, i32::from))
}
#[no_mangle]
pub extern "C" fn rx(data: u8) -> bool {
    with(|m| {
        let queue = &mut port!(m).rx;
        if queue.len() == 32 { return false; }
        queue.push_back(data);
        true
    })
}
#[no_mangle]
pub extern "C" fn command_done(slot: usize) { with(|m| port!(m).done(slot)); }
#[no_mangle]
pub extern "C" fn finish(status: u32) {
    with(|m| {
        let ctl = port!(m);
        ctl.wire_busy = false;
        ctl.nack = status & (1 << 10) != 0;
        ctl.int_raw |= status;
        ctl.regs.write(0x80, ctl.regs.read(0x80) & !1);
        // Host completion changes the optional IRQ source outside an MMIO write.
        #[cfg(feature = "s3")]
        esp_periph::Dispatch::refresh_optional(&mut m.bus.periph, 0x13);
        m.sync_irq();
    });
}
// Matrix inputs and outputs are independent. A broken route must not be
// replaced with the sensor's schematic IO number.
#[no_mangle]
pub extern "C" fn route(signal: usize) -> i32 {
    with(|m| {
        let p = &m.bus.periph;
        CHIP.0.routes(&p.gpio, &p.io_mux).matrix_input(signal).map_or(-1, i32::from)
    })
}
#[no_mangle]
pub extern "C" fn pad(io: u8) -> u32 {
    with(|m| {
        let p = &m.bus.periph;
        let pins = CHIP.0.routes(&p.gpio, &p.io_mux);
        let i = usize::from(io);
        let mux = p.io_mux.read(4 + io as u32 * 4);
        let mode = if pins.matrix_output(i, CHIP.1) { 3 }
            else if pins.matrix_output(i, CHIP.1 - 1) { 4 }
            else if p.uart[1].wire.tx_pins & (1u64 << io) != 0 { 5 }
            else {
                match pins.software_output(io) {
                    Some(true) if p.gpio.pin[i] & 4 != 0 => 0,
                    Some(true) => 2, Some(false) => 1, None => 0,
                }
            };
        mode | (mux & 0x180)
    })
}
#[no_mangle]
pub extern "C" fn levels(mask: u32, values: u32, bank: u8) {
    with(|m| {
        let gpio = &mut m.bus.periph.gpio;
        let mut changed = false;
        for pin in (bank * 32)..CHIP.2.min(bank * 32 + 32) {
            if mask & (1 << (pin % 32)) != 0 {
                changed |= gpio.set_input(pin, values & (1 << (pin % 32)) != 0);
            }
        }
        gpio.input_changes.clear();
        if changed { m.sync_irq(); }
    });
}
