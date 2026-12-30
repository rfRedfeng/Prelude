// Included in the pinned upstream crate. No new peripheral register handlers.
// Each instance has its own Wasm linear memory and its own clock.
use std::sync::atomic::{AtomicU32, Ordering::Relaxed};
use wasm_bindgen::prelude::*;

static CHANGES: AtomicU32 = AtomicU32::new(0);
static TIMERS: AtomicU32 = AtomicU32::new(0);
pub(crate) fn mark(bits: u32) { CHANGES.fetch_or(bits, Relaxed); }
pub(crate) fn timer(id: u32, word: u32) {
    if word & 0xff00 != 0 { TIMERS.fetch_or(1 << id, Relaxed); }
    else { TIMERS.fetch_and(!(1 << id), Relaxed); }
    mark(1);
}
#[inline]
pub(crate) fn yield_now() -> bool {
    CHANGES.load(Relaxed) != 0
}
#[inline]
pub(crate) fn active_timers() -> bool { TIMERS.load(Relaxed) != 0 }

#[wasm_bindgen]
pub fn prelude_changes() -> u32 { CHANGES.swap(0, Relaxed) }
#[wasm_bindgen]
pub fn prelude_hclk() -> u32 { crate::sys().p.prelude_hclk() }
#[wasm_bindgen]
pub fn prelude_gpio(port: u8) -> Vec<u32> { crate::sys().p.prelude_gpio(port) }
