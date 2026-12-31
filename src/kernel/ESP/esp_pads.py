"""Connect existing esp32sim pins to SocBus::take_host_event.

Only the pinned source copy staged inside lab/debug-engines is patched. GPIO
writes and interrupts remain owned by the upstream device, not the wrapper.
"""

# Existing SoC-specific data paths, not a common register map. The S31 uses
# Pads with its own matrix and hold semantics instead of esp_periph::Gpio.
gpio = {
    'esp32': 'self.periph.gpio.gpio',
    'esp32c6': 'self.periph.gpio',
    'esp32c5': 'self.periph.gpio.g',
    'esp32p4': 'self.periph.gpio.g',
    'esp32s31': 'self.inner.pads',
}


def once(data, before, after):
    if data.count(before) != 1:
        raise ValueError('Unexpected ESP source near ' + before)
    return data.replace(before, after)


def patch(path, raw):
    if path.suffix != '.rs':
        return raw
    chip = path.parts[0]
    if str(path) == 'esp-periph/src/gpio.rs':
        data = raw.decode()
        data = once(data, 'pub struct Gpio {', 'pub struct Gpio {\n    pub pads_dirty: bool,')
        data = once(data, 'Gpio { out: 0,', 'Gpio { pads_dirty: false, out: 0,')
        data = once(data, 'self.pin[pin] = v;', '''self.pads_dirty |= (self.pin[pin] ^ v) & 4 != 0;
        self.pin[pin] = v;''')
        data = once(data, 'let vis = self.out & self.enable;',
                    '''self.pads_dirty |= old_out != self.out || old_enable != self.enable;
        let vis = self.out & self.enable;''')
        data = once(data, 'self.pull_up = (self.pull_up & !mask)',
                    '''self.pads_dirty |= (self.pull_up & mask != 0) != up || (self.pull_down & mask != 0) != down;
        self.pull_up = (self.pull_up & !mask)''')
    elif str(path) == 'esp32s31/src/pads.rs':
        data = raw.decode()
        data = once(data, 'pub struct Pads {', 'pub struct Pads {\n    pub pads_dirty: bool,')
        data = once(data, 'Self { out: 0,', 'Self { pads_dirty: false, out: 0,')
        data = once(data, 'self.write_register(address, value)?;',
                    'self.write_register(address, value)?;\n        self.pads_dirty = true;')
        data = once(data, 'impl Pads {', '''impl Pads {
    pub(crate) fn prelude_state(&self, pin: usize) -> Option<esp_soc::GpioState> {
        if !Self::valid(pin) { return None; }
        let e = self.electrical(pin);
        Some(esp_soc::GpioState::new(e.drive == Drive::High,
            matches!(e.drive, Drive::High | Drive::Low), e.pull_up, e.pull_down))
    }''')
    elif chip in gpio and path.name in ('soc.rs', 'bus.rs'):
        data = raw.decode()
        field = gpio[chip] + '.pads_dirty'
        # A pending edge must both stop the interpreter block and return
        # control to the circuit before the next firmware register access.
        if path.name == ('soc.rs' if chip == 'esp32s31' else 'bus.rs'):
            anchor = 'fn block_break(&self) -> bool {'
            data = once(data, anchor, anchor + ' ' + field + ' ||')
        if path.name == 'soc.rs':
            take = 'std::mem::take(&mut ' + field + ')'
            if chip == 'esp32c6':
                data = once(data, 'fn take_host_event(&mut self) -> bool { self.periph.radio.take_tx_started() }',
                            'fn take_host_event(&mut self) -> bool { self.periph.radio.take_tx_started() | ' + take + ' }')
            else:
                data = once(data, 'fn gpio_set_input(&mut self, pin: u8, level: bool) {',
                            'fn take_host_event(&mut self) -> bool { ' + take + ' }\n'
                            '    fn gpio_set_input(&mut self, pin: u8, level: bool) {')
            if chip in ('esp32p4', 'esp32c5'):
                # Follow C6's upstream gpio_state using each device's own
                # normalized mux and register array. Only software GPIO.
                limit = 57 if chip == 'esp32p4' else 29
                data = once(data, 'fn gpio_input(&self) -> u64 {', '''fn gpio_state(&self, pin: u8) -> Option<esp_soc::GpioState> {
        if pin >= ''' + str(limit) + ''' { return None; }
        let bit = 1u64 << pin;
        let gpio = &self.periph.gpio.g;
        let mux = self.periph.io_mux.read(4 + u32::from(pin) * 4);
        Some(esp_soc::GpioState::new(gpio.out & bit != 0,
            gpio.enable & bit != 0, mux & (1 << 8) != 0, mux & (1 << 7) != 0))
    }
    fn gpio_input(&self) -> u64 {''')
            elif chip == 'esp32s31':
                data = once(data, '''fn gpio_state(&self, pin: u8) -> Option<GpioState> {
        let _ = pin;
        None
    }''', '''fn gpio_state(&self, pin: u8) -> Option<GpioState> {
        self.inner.pads.prelude_state(usize::from(pin))
    }''')
    else:
        return raw
    return data.encode()
