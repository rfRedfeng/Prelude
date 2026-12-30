// Adapter for the upstream Thumb interpreter. Its peripheral bus belongs to
// this Wasm instance. Host callbacks never reenter Wasm or change guest RAM.
#![allow(dead_code, unused_imports)]
use std::cell::{Cell, RefCell};
mod cpu;
use cpu::{Cpu, FlatMemory};
use system::WasmSystem;

#[link(wasm_import_module = "bus")]
extern "C" {
    fn read(addr: u32, width: u32) -> u32;
    fn write(addr: u32, width: u32, value: u32);
}

thread_local! {
    static MACHINE: RefCell<Option<(Cpu, FlatMemory)>> = const { RefCell::new(None) };
    static FLASH: RefCell<[u8;65536]> = const { RefCell::new([0;65536]) };
    static BREAK: Cell<bool> = const { Cell::new(false) };
}
pub fn sys() -> &'static WasmSystem {
    // A standalone single-thread Wasm instance owns its system for its lifetime.
    thread_local! { static SYS: &'static WasmSystem = Box::leak(Box::new(WasmSystem::default())); }
    SYS.with(|s| *s)
}
mod peripherals { pub mod nvic { pub mod irq {
    pub const HARD_FAULT: i32 = -13;
    pub const SYSTICK: i32 = -1;
}}}
mod interrupts { pub fn intr_next() -> i32 { -100 } }
mod system {
    use super::*;
    use std::sync::atomic::AtomicBool;
    pub static CPU_SLEEPING: AtomicBool = AtomicBool::new(false);
    pub fn take_i2c_start_break() -> bool { BREAK.with(|v| v.replace(false)) }
    pub fn note_i2c_start_break_hit() {}
    pub fn batch_progress_store(_:u32) {}
    pub fn debug_halted() -> bool { false }
    pub fn mpu_gate_on() -> bool { false }
    pub fn watch_on() -> bool { false }
    pub fn nvic_pending_hint() -> bool { false }
    pub fn nvic_drop_hint() {}
    // No debug probe, MPU, deep sleep or in-core NVIC. Host schedules exceptions
    // at instruction boundaries. Cpu owns stacking, execution and EXC_RETURN.
    #[derive(Default)] pub struct WasmSystem { pub p: Bus, pub swd: Off, pub mpu: Off }
    #[derive(Default)] pub struct Off;
    impl Off {
        pub fn enabled(&self)->bool { false }
        pub fn vc_harderr(&self)->bool { false }
        pub fn halt_from_model(&self) {}
        pub fn check_watch(&self,_:u32,_:u32,_:bool) {}
        pub fn clear_active_bit(&mut self,_:i32) {}
        pub fn clear_current_interrupt(&mut self) {}
        pub fn systick_take(&mut self) {}
        pub fn push_active(&mut self,_:i32) {}
        pub fn has_pending(&self)->bool { false }
    }
    impl WasmSystem {
        pub fn set_privileged(&self,_:bool) {}
        pub fn mpu_check_data_slow(&self,_:u32,_:bool)->bool { true }
        pub fn mpu_check_exec_slow(&self,_:u32)->bool { true }
    }
    #[derive(Default)] pub struct Bus { pub nvic: RefCell<Off> }
    impl Bus {
        pub fn read(&self,_:&WasmSystem,a:u32,n:u32)->u32 {
            BREAK.with(|v| v.set(true));
            unsafe { read(a,n) }
        }
        pub fn write(&self,_:&WasmSystem,a:u32,n:u32,v:u32) {
            BREAK.with(|x| x.set(true));
            unsafe { write(a,n,v) }
        }
        pub fn in_deep_sleep(&self)->bool { false }
        pub fn rcc_wake_from_stop(&self,_:&WasmSystem) {}
    }
}

#[no_mangle]
pub fn buffer() -> *mut u8 { FLASH.with(|f| f.borrow_mut().as_mut_ptr()) }
#[no_mangle]
pub fn boot(n: usize) {
    FLASH.with(|f| {
        let image = f.borrow();
        let word = |i| u32::from_le_bytes(image[i..i+4].try_into().unwrap());
        let mut cpu = Cpu::new(word(0), word(4));
        cpu.dsp = false;
        let mut mem = FlatMemory::new(65536,20480);
        mem.load(&image[..n],0x08000000);
        MACHINE.with(|m| m.replace(Some((cpu,mem))));
    });
}
fn with_cpu<T>(f:impl FnOnce(&mut Cpu,&mut FlatMemory)->T)->T {
    MACHINE.with(|m| {
        let mut pair=m.borrow_mut();
        let (c,mem)=pair.as_mut().unwrap();
        f(c,mem)
    })
}
#[no_mangle]
pub fn run(n:u32)->u32 {
    BREAK.with(|v|v.set(false));
    with_cpu(|c,m| {
        let done=c.run(sys(),m,n);
        if c.fault.is_some() { return u32::MAX; }
        // A sleeping CPU may consume the remainder without executing it.
        #[cfg(cosim_debug)]
        debug::record(done);
        if c.sleeping { n } else { done }
    })
}
#[no_mangle]
pub fn pc()->u32 { with_cpu(|c,_| c.regs.r[15]) }
#[no_mangle]
pub fn exception()->u32 { with_cpu(|c,_| c.ipsr | (c.regs.primask<<16)) }
#[no_mangle]
pub fn enter(irq:i32) { with_cpu(|c,m| c.take_exception(sys(),m,irq)); }

#[cfg(cosim_debug)]
mod debug;
