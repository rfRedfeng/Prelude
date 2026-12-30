use super::{with_cpu, Cell};

thread_local! { static COUNT: Cell<u64> = const { Cell::new(0) }; }

pub(super) fn record(done: u32) {
    COUNT.with(|n| n.set(n.get() + u64::from(done)));
}

#[no_mangle]
pub fn debug_count() -> f64 { COUNT.with(|n| n.get() as f64) }

#[no_mangle]
pub fn debug_state() -> u32 { with_cpu(|c, _| c.sleeping as u32) }

#[no_mangle]
pub fn debug_reg(i: usize) -> u32 {
    with_cpu(|c, _| match i {
        0..=14 => c.regs.r[i],
        15 => c.regs.r[15] & !1,
        16 => (c.regs.xpsr & 0xf8000000) | 0x01000000 | c.ipsr,
        17 => c.regs.control & if c.ipsr == 0 { 3 } else { 1 },
        18 => c.read_msp(),
        19 => c.read_psp(),
        20 => c.regs.primask,
        _ => u32::MAX,
    })
}

#[no_mangle]
pub fn debug_peek(addr: u32) -> u32 {
    with_cpu(|_, m| m.ram.get(addr.wrapping_sub(m.ram_base) as usize)
        .map_or(u32::MAX, |v| *v as u32))
}
