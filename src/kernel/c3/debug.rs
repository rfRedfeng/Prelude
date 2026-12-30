// Read the paused interpreter in this Wasm instance. Do not dispatch a bus
// read: even a read-only debug operation must not acknowledge an interrupt.
use super::with;
#[cfg(not(feature = "s3"))]
use esp32c3::bus::{DRAM_HIGH, DRAM_IN_SRAM, DRAM_LOW};
#[cfg(feature = "s3")]
use esp32s3::bus::{DRAM_HIGH, DRAM_LOW};
#[cfg(feature = "s3")]
const DRAM_IN_SRAM: usize = 0x8000; // SocBus::region, SRAM data alias

#[no_mangle]
pub extern "C" fn debug_count(core: usize) -> f64 {
    with(|m| {
        let c = &m.cores[core];
        // C3 also charges its insn_count for skipped WFI cycles.
        #[cfg(not(feature = "s3"))]
        { c.retired_count as f64 }
        #[cfg(feature = "s3")]
        { c.insn_count as f64 }
    })
}

#[no_mangle]
pub extern "C" fn debug_state(core: usize) -> u32 {
    with(|m| {
        #[cfg(feature = "s3")]
        {
            use esp_soc::{CoreState, Soc};
            match esp32s3::S3::core_state(&m.bus, core) {
                CoreState::Reset => return 2,
                CoreState::Held => return 3,
                CoreState::Running => {}
            }
        }
        m.cores[core].waiting as u32
    })
}

#[no_mangle]
pub extern "C" fn debug_reg(core: usize, index: usize) -> u32 {
    with(|m| {
        let c = &m.cores[core];
        match index {
            0 => c.pc,
            64 => m.bus.periph.gpio.out as u32,
            65 => m.bus.periph.gpio.enable as u32,
            #[cfg(feature = "s3")]
            66 => (m.bus.periph.gpio.out >> 32) as u32,
            #[cfg(feature = "s3")]
            67 => (m.bus.periph.gpio.enable >> 32) as u32,
            _ => {
                #[cfg(not(feature = "s3"))]
                match index {
                    1..=32 => c.x[index - 1],
                    33 => c.mstatus, 34 => c.mtvec, 35 => c.mepc,
                    36 => c.mcause, 37 => c.mtval, 38 => c.mie,
                    _ => u32::MAX,
                }
                #[cfg(feature = "s3")]
                match index {
                    // Logical registers are relative to the current Xtensa window.
                    1..=16 => c.get_ar((index - 1) as u8),
                    17 => c.ps, 18 => c.windowbase, 19 => c.windowstart,
                    20 => c.sar, 21 => c.ccount, 22 => c.exccause,
                    23 => c.excvaddr, 24 => c.intenable, 25 => c.interrupt,
                    _ => u32::MAX,
                }
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn debug_peek(address: u32) -> u32 {
    if !(DRAM_LOW..DRAM_HIGH).contains(&address) { return u32::MAX; }
    with(|m| m.bus.sram[(address - DRAM_LOW) as usize + DRAM_IN_SRAM] as u32)
}
