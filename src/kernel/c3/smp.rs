// Inserted into esp_soc::Machine for the offline S3 build only. Upstream
// run_until_cycle schedules core zero only. Share the chip's time between
// both cores, including the APP CPU ROM reset and FreeRTOS wakeups.
// No scripts, external debug hooks or host timing models are installed.
fn cosim_smp(&mut self, target: u64, quantum: u64) -> RunUntil {
    loop {
        let now = self.bus.cycles();
        if now >= target { return RunUntil::Reached; }
        if self.bus.sw_reset() { return RunUntil::Stop(Stop::SwReset); }
        self.refresh_irq();
        let app = match S::core_state(&self.bus, 1) {
            CoreState::Reset => { self.core_held[1] = true; false }
            CoreState::Held => false,
            CoreState::Running => {
                if self.core_held[1] {
                    self.core_held[1] = false;
                    S::reset_core_with_bus(&mut self.cores[1], &mut self.bus, 1);
                }
                true
            }
        };
        let on = [true, app];
        let busy = [0, 1].map(|i| on[i] && (!self.cores[i].waiting() || self.cores[i].irq_pending()));
        let limit = self.idle_budget(target - now, &on);
        // Both running: neither can speculate beyond an edge on the other
        // core. A lone runnable core may retire one bounded block at a time.
        let mut elapsed = if busy == [true, true] { 1 } else { limit };
        let mut yielded = false;
        for i in 0..2 {
            if !busy[i] { continue; }
            let (used, stop) = self.step_blocks(i, elapsed.min(quantum) as u32);
            if let Some(s) = stop { return RunUntil::Stop(s); }
            if used == 0 || u64::from(used) > elapsed { return RunUntil::Stop(Stop::Halted); }
            elapsed = u64::from(used);
            yielded |= self.bus.take_host_event();
        }
        for i in 0..2 {
            if on[i] && !busy[i] { self.cores[i].idle_advance(elapsed as u32); }
        }
        self.run_steps += elapsed;
        if self.after_round(elapsed) { return RunUntil::Stop(Stop::Halted); }
        if self.bus.sw_reset() { return RunUntil::Stop(Stop::SwReset); }
        if yielded || self.bus.take_host_event() { return RunUntil::Yield; }
    }
}
