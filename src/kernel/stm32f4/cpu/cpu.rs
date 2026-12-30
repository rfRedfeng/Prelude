// Adapter for the upstream Thumb interpreter. Its peripheral bus belongs to
// this Wasm instance. Host callbacks never reenter Wasm or change guest RAM.
#![allow(dead_code, unused_imports)]
use std::cell::{Cell, RefCell};
mod cpu;
use cpu::{Cpu, FlatMemory};
use system::WasmSystem;

#[link(wasm_import_module = "bus")]
extern "C" {
    fn read(addr: u32, width: u32, retired: u32) -> u32;
    fn write(addr: u32, width: u32, value: u32);
}

thread_local! {
    static MACHINE: RefCell<Option<(Cpu, FlatMemory)>> = const { RefCell::new(None) };
    static FLASH: RefCell<[u8;FLASH_SIZE]> = const { RefCell::new([0;FLASH_SIZE]) };
    static BREAK: Cell<bool> = const { Cell::new(false) };
    static RETIRED: Cell<u32> = const { Cell::new(0) };
}
pub fn sys() -> &'static WasmSystem {
    // A standalone single-thread Wasm instance owns its system for its lifetime.
    thread_local! { static SYS: &'static WasmSystem = Box::leak(Box::new(WasmSystem::default())); }
    SYS.with(|s| *s)
}
mod peripherals {
    pub mod nvic {
        pub mod irq {
            pub const HARD_FAULT: i32 = -13;
            pub const SYSTICK: i32 = -1;
        }
    }
}
mod interrupts {
    pub fn intr_next() -> i32 {
        -100
    }
}
mod system {
    use super::*;
    use std::sync::atomic::AtomicBool;
    pub static CPU_SLEEPING: AtomicBool = AtomicBool::new(false);
    pub fn take_i2c_start_break() -> bool {
        BREAK.with(|v| v.replace(false))
    }
    pub fn note_i2c_start_break_hit() {}
    pub fn batch_progress_store(done: u32) {
        RETIRED.with(|count| count.set(done));
    }
    pub fn debug_halted() -> bool {
        false
    }
    pub fn mpu_gate_on() -> bool {
        false
    }
    pub fn watch_on() -> bool {
        false
    }
    pub fn nvic_pending_hint() -> bool {
        false
    }
    pub fn nvic_drop_hint() {}
    // No debug probe, MPU, deep sleep or in-core NVIC. Host schedules exceptions
    // at instruction boundaries. Cpu owns stacking, execution and EXC_RETURN.
    #[derive(Default)]
    pub struct WasmSystem {
        pub p: Bus,
        pub swd: Off,
        pub mpu: Off,
        privileged: Cell<bool>,
    }
    #[derive(Default)]
    pub struct Off;
    impl Off {
        pub fn enabled(&self) -> bool {
            false
        }
        pub fn vc_harderr(&self) -> bool {
            false
        }
        pub fn halt_from_model(&self) {}
        pub fn check_watch(&self, _: u32, _: u32, _: bool) {}
        pub fn clear_active_bit(&mut self, _: i32) {}
        pub fn clear_current_interrupt(&mut self) {}
        pub fn systick_take(&mut self) {}
        pub fn push_active(&mut self, _: i32) {}
        pub fn has_pending(&self) -> bool {
            false
        }
    }
    impl WasmSystem {
        pub fn set_privileged(&self, value: bool) {
            self.privileged.set(value);
        }
        fn check_access(&self, addr: u32) -> bool {
            if (0xe000e000..0xe000f000).contains(&addr) && !self.privileged.get() {
                reject(3, addr);
                return false;
            }
            true
        }
        pub fn mpu_check_data_slow(&self, _: u32, _: bool) -> bool {
            true
        }
        pub fn mpu_check_exec_slow(&self, _: u32) -> bool {
            true
        }
    }
    #[derive(Default)]
    pub struct Bus {
        pub nvic: RefCell<Off>,
    }
    impl Bus {
        pub fn read(&self, sys: &WasmSystem, a: u32, n: u32) -> u32 {
            yield_cpu();
            if !sys.check_access(a) {
                return 0;
            }
            unsafe { read(a, n, RETIRED.with(Cell::get)) }
        }
        pub fn write(&self, sys: &WasmSystem, a: u32, n: u32, v: u32) {
            yield_cpu();
            if sys.check_access(a) {
                unsafe { write(a, n, v) }
            }
        }
        pub fn in_deep_sleep(&self) -> bool {
            false
        }
        pub fn rcc_wake_from_stop(&self, _: &WasmSystem) {}
    }
}

use cpu::{current_privileged, Memory};
const FLASH_SIZE: usize = 1024 * 1024;
const FLASH_BASE: u32 = 0x08000000;
const SRAM: u32 = 0x20000000;
const TOP: u32 = SRAM + 192 * 1024;

thread_local! {
    static FAIL: Cell<(u32, u32)> = const { Cell::new((0, 0)) };
}
fn yield_cpu() {
    BREAK.with(|b| b.set(true));
}
fn reject(code: u32, address: u32) {
    FAIL.with(|f| {
        if f.get().0 == 0 {
            f.set((code, address))
        }
    });
    yield_cpu();
}
#[no_mangle]
pub fn fault_code() -> u32 {
    FAIL.with(|f| f.get().0)
}
#[no_mangle]
pub fn fault_addr() -> u32 {
    FAIL.with(|f| f.get().1)
}

#[inline(always)]
fn can_fetch(mem: &FlatMemory, pc: u32) -> bool {
    let i = pc.wrapping_sub(FLASH_BASE) as usize;
    if i < 8 || i > mem.flash.len() - 2 {
        return false;
    }
    mem.flash[i + 1] < 0xe8 || i + 4 <= mem.flash.len()
}

fn debug_psr(c: &Cpu) -> u32 {
    (c.regs.xpsr & 0xf8000000) | 0x01000000 | c.ipsr
}
fn mrs(c: &Cpu, sysm: u32) -> Option<u32> {
    let apsr = c.regs.xpsr & 0xf8000000;
    Some(match sysm {
        0 | 2 => apsr,
        1 | 3 => apsr | c.ipsr,
        5 | 7 => c.ipsr,
        6 => 0,
        8 | 9 | 16 if !current_privileged(c) => 0,
        8 => c.read_msp(),
        9 => c.read_psp(),
        16 => c.regs.primask,
        20 => c.regs.control & if c.ipsr == 0 { 3 } else { 1 },
        _ => return None,
    })
}
fn msr(c: &mut Cpu, sysm: u32, v: u32) -> bool {
    match sysm {
        0..=3 => c.regs.xpsr = (c.regs.xpsr & !0xf8000000) | (v & 0xf8000000),
        8 | 9 | 16 | 20 if !current_privileged(c) => {}
        8 => c.write_msp(v & !3),
        9 => c.write_psp(v & !3),
        16 => {
            c.regs.primask = v & 1;
            yield_cpu();
        }
        20 => {
            if v & 4 != 0 {
                return false;
            }
            let msp = c.read_msp();
            let psp = c.read_psp();
            c.regs.msp = msp;
            c.regs.psp = psp;
            c.regs.control = if c.ipsr == 0 {
                v & 3
            } else {
                (c.regs.control & 2) | (v & 1)
            };
            c.regs.r[13] = if c.ipsr == 0 && v & 2 != 0 { psp } else { msp };
            cpu::sync_privilege(c, sys());
        }
        _ => return false,
    }
    true
}

// PM0214 §2.3. Non-FP basic frames only. Never repair a broken Thumb bit.
fn vector(c: &Cpu, mem: &FlatMemory, irq: i32) -> Option<u32> {
    if !matches!(irq, -5 | -2 | -1 | 0..=90) || c.regs.primask != 0 || (irq == -5 && c.ipsr != 0) {
        reject(4, c.regs.r[15] & !1);
        return None;
    }
    let sp = c.regs.r[13];
    if !(SRAM + 32..=TOP).contains(&sp) || sp & 3 != 0 {
        reject(5, sp);
        return None;
    }
    // Hardware reads VTOR even when an unprivileged thread invoked SVC.
    yield_cpu();
    let vtor = unsafe { read(0xe000ed08, 4, 0) };
    let offset = (irq + 16) as u32 * 4;
    if vtor & 0x1ff != 0
        || vtor.wrapping_sub(FLASH_BASE) > mem.flash.len() as u32
        || (vtor - FLASH_BASE + offset + 4) > mem.flash.len() as u32
    {
        reject(4, vtor);
        return None;
    }
    let pc = mem.read32(vtor + offset);
    if pc & 1 == 0 || !can_fetch(mem, pc & !1) {
        reject(4, vtor + offset);
        return None;
    }
    Some(pc)
}
fn check_return(c: &Cpu, mem: &FlatMemory, exc: u32, stack: &[i32]) -> bool {
    if !matches!(
        exc,
        cpu::EXC_RETURN_MSP | cpu::EXC_RETURN_PSP | cpu::EXC_RETURN_HANDLER
    ) {
        reject(5, exc);
        return false;
    }
    let sp = if exc == cpu::EXC_RETURN_PSP {
        c.regs.psp
    } else {
        c.regs.r[13]
    };
    if stack.is_empty()
        || (stack.len() > 1) != (exc == cpu::EXC_RETURN_HANDLER)
        || !(SRAM..=TOP - 32).contains(&sp)
        || sp & 3 != 0
    {
        reject(5, sp);
        return false;
    }
    let pc = mem.read32(sp + 24);
    let psr = mem.read32(sp + 28);
    let expected = stack.iter().rev().nth(1).map_or(0, |irq| (irq + 16) as u32);
    if psr & (1 << 24) == 0
        || psr & 0x1ff != expected
        || !can_fetch(mem, pc & !1)
        || sp + 32 + ((psr >> 7) & 4) > TOP
    {
        reject(5, sp);
        return false;
    }
    yield_cpu();
    true
}

#[no_mangle]
pub fn buffer() -> *mut u8 {
    FLASH.with(|f| f.borrow_mut().as_mut_ptr())
}

#[no_mangle]
pub fn boot(n: usize) {
    FAIL.with(|f| f.set((0, 0)));
    MACHINE.with(|m| m.replace(None));
    if !(10..=FLASH_SIZE).contains(&n) {
        reject(1, n as u32);
        return;
    }
    let mut mem = FlatMemory::new(n, (TOP - SRAM) as usize);
    FLASH.with(|f| mem.flash.copy_from_slice(&f.borrow()[..n]));
    let sp = mem.read32(FLASH_BASE);
    let pc = mem.read32(FLASH_BASE + 4);
    if sp <= SRAM || sp > TOP || sp & 7 != 0 {
        reject(1, sp);
        return;
    }
    if pc & 1 == 0 || !can_fetch(&mem, pc & !1) {
        reject(1, pc);
        return;
    }
    let mut cpu = Cpu::new(sp, pc);
    cpu::sync_privilege(&cpu, sys());
    cpu.regs.r[14] = u32::MAX;
    cpu.deliver_irqs = true;
    MACHINE.with(|m| m.replace(Some((cpu, mem))));
}
fn with_cpu(f: impl FnOnce(&mut Cpu, &mut FlatMemory) -> u32) -> u32 {
    MACHINE.with(|m| {
        m.borrow_mut()
            .as_mut()
            .map_or(u32::MAX, |(c, mem)| f(c, mem))
    })
}
#[no_mangle]
pub fn run(n: u32) -> u32 {
    if fault_code() != 0 {
        return u32::MAX;
    }
    BREAK.with(|v| v.set(false));
    system::batch_progress_store(0);
    with_cpu(|c, m| {
        let done = c.run(sys(), m, n);
        if let Some(ref f) = c.fault {
            reject(6, f.pc);
        }
        if !can_fetch(m, c.regs.r[15] & !1) {
            reject(2, c.regs.r[15] & !1);
        }
        if fault_code() != 0 {
            u32::MAX
        } else {
            done
        }
    })
}
#[no_mangle]
pub fn reg(i: usize) -> u32 {
    with_cpu(|c, _| match i {
        0..=14 => c.regs.r[i],
        15 => c.regs.r[15] & !1,
        16 => debug_psr(c),
        17 => mrs(c, 20).unwrap(),
        18 => c.read_msp(),
        19 => c.read_psp(),
        20 => c.regs.primask,
        _ => u32::MAX,
    })
}
#[no_mangle]
pub fn pc() -> u32 {
    reg(15)
}
#[no_mangle]
pub fn sleeping() -> u32 {
    with_cpu(|c, _| c.sleeping as u32)
}
#[no_mangle]
pub fn exception() -> u32 {
    with_cpu(|c, _| c.ipsr | (c.regs.primask << 16))
}
#[no_mangle]
pub fn enter(irq: i32) {
    if fault_code() == 0 {
        with_cpu(|c, m| {
            c.take_exception(sys(), m, irq);
            0
        });
    }
}
#[no_mangle]
pub fn peek(addr: u32) -> u32 {
    with_cpu(|_, m| {
        m.ram
            .get(addr.wrapping_sub(SRAM) as usize)
            .map_or(u32::MAX, |v| *v as u32)
    })
}
