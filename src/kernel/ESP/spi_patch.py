"""Suspend SPI2 after upstream DMA gather, before completion and RX scatter."""

def bridge(path, data):
    if path == "esp-soc/src/pins.rs":
        return data.replace("pins.cs |= 1 << pin;", "// Software CS is already driven by the GPIO pad.", 1)
    if path == 'esp-periph/src/gpspi.rs':
        data = data.replace('if self.pending.is_some() { 1 << 24 }', 'if self.pending.is_some() || self.wire.is_some() { 1 << 24 }')
        return data.replace('pub struct GpSpi {', 'pub struct GpSpi { pub wire: Option<GpSpiTransfer>,').replace('GpSpi { regs:', 'GpSpi { wire: None, regs:').replace('pub fn abort_transfer(&mut self) {','pub fn abort_transfer(&mut self) { self.wire = None;')
    if path not in ('esp32c3/src/bus.rs', 'esp32s3/src/bus/dma.rs', 'esp32c6/src/bus.rs'):
        return data
    s3 = 'esp32s3' in path
    c6 = 'esp32c6' in path
    marker = '    fn ' + ('deliver_gpspi_transfer' if s3 else 'deliver_board_events' if c6 else 'deliver_spi2_transfer')
    start = data.index(marker)
    pins = 'self.periph.spi2_pins()'
    if c6:
        a = data.index('esp_soc::pins::ChipPins::C6.routes', start)
        pins = data[a:data.index(';', a)]
    scatter = 'self.gpspi_dma_rx(2, &data)' if s3 else 'self.spi2_dma_rx(&data)'
    methods = '''
    pub fn prelude_pins(&self) -> esp_soc::board::SpiPins { PINS }
    pub fn prelude_complete(&mut self, rx: &[u8]) {
        if let Some(t) = self.periph.spi2.wire.take() {
            self.periph.spi2.finish_transfer(t, rx);
            if let Some(data) = self.periph.spi2.dma_rx.take() { SCATTER; }
            self.irq_dirty = true;
        }
    }
'''.replace('PINS', pins).replace('SCATTER', scatter)
    if s3:
        at = data.index('        // Chip select', start)
        return data[:start] + methods + data[start:at] + '        if host == 2 { self.periph.spi2.wire = Some(transfer); self.pads_changed = true; return; }\n' + data[at:]
    a = data.index('let rx = if self.board.uses_spi_pins()', start)
    end = data.index('self.spi2_dma_rx(&data); }', a) + len('self.spi2_dma_rx(&data); }')
    flag = 'self.periph.gpio.pads_dirty' if c6 else 'self.pads_changed'
    return data[:start] + methods + data[start:a] + 'self.periph.spi2.wire = Some(transfer); ' + flag + ' = true;' + data[end:]


def extra(path, data):
    if path == 'esp32p4/src/periph.rs':
        return data.replace('spi2: GpSpi::new(),', 'spi2: GpSpi::new().diverting_dma_rx(),')
    if path == 'esp32p4/src/bus.rs':
        start = data.index('    fn deliver_board_events(')
        a = data.index('let rx = self.board.spi_transfer(2,', start)
        b = data.index('self.irq_dirty = true;', a)
        return data[:start] + '''
    pub fn prelude_pins(&self) -> esp_soc::board::SpiPins {
        let gpio = &self.periph.gpio;
        let mask = |sig| (0..55).filter(|&i| gpio.out_signal(i) == sig)
            .fold(0u64, |m, i| m | (1u64 << i));
        let q = gpio.g.func_in_sel[54];
        esp_soc::board::SpiPins { sclk: mask(53), mosi: mask(55),
            miso: (q & 0xc0 == 0x80).then_some((q & 63) as u8), cs: mask(62) }
    }
    pub fn prelude_complete(&mut self, rx: &[u8]) {
        if let Some(t) = self.periph.spi2.wire.take() {
            self.periph.spi2.finish_transfer(t, rx);
            if let Some(data) = self.periph.spi2.dma_rx.take() {
                if let Some(ch) = self.periph.axi_dma.gdma.in_channel_for(1) {
                    let mut channel = self.periph.axi_dma.gdma.inp[ch];
                    let mut changed = false;
                    channel.receive(self, &data, Some(data.len() as u32), false, Self::is_periph, &mut changed);
                    self.periph.axi_dma.gdma.inp[ch] = channel;
                }
            }
            self.irq_dirty = true;
        }
    }
''' + data[start:a] + 'self.periph.spi2.wire = Some(transfer); self.periph.gpio.g.pads_dirty = true; ' + data[b:]
    if path == 'esp32s31/src/pads.rs':
        return data.replace('pub struct Pads {', 'pub struct Pads { pub spi_q: u32,').replace('Self { pads_dirty: false, out: 0,', 'Self { spi_q: 0, pads_dirty: false, out: 0,').replace('if address == PMU_PAD_HOLD { return Ok(0); }', 'if address == GPIO_BASE + 0x2f4 + 54*4 { return Ok(self.spi_q); } if address == PMU_PAD_HOLD { return Ok(0); }').replace('if let Some(pin) = Self::pin_at(address, IO_MUX_BASE) { self.iomux', 'if address == GPIO_BASE + 0x2f4 + 54*4 { self.spi_q = value; return Ok(()); } if let Some(pin) = Self::pin_at(address, IO_MUX_BASE) { self.iomux')
    if path == 'esp32s31/src/soc.rs':
        start = data.index('    fn deliver_spi(&mut self)')
        a = data.index('let rx = self.board.spi_transfer(2,', start)
        b = data.index('self.irq_dirty = true;', a)
        return data[:start] + '''
    pub fn prelude_pins(&self) -> esp_soc::board::SpiPins {
        let pads = &self.inner.pads;
        let mask = |sig| (0..62).filter(|&i| pads.routed_signal(i) == Some((sig, false)))
            .fold(0u64, |m, i| m | (1u64 << i));
        let q = pads.spi_q;
        esp_soc::board::SpiPins { sclk: mask(53), mosi: mask(55),
            miso: (q & 0x300 == 0x200).then_some(q as u8), cs: mask(62) }
    }
    pub fn prelude_complete(&mut self, rx: &[u8]) {
        if let Some(t) = self.inner.spi2.wire.take() {
            self.inner.spi2.finish_transfer(t, rx);
            if let Some(data) = self.inner.spi2.dma_rx.take() { self.spi_dma_rx(2, &data); }
            self.irq_dirty = true;
        }
    }
''' + data[start:a] + 'self.inner.spi2.wire = Some(transfer); self.inner.pads.pads_dirty = true; ' + data[b:]
    if path == 'esp32/src/spi.rs':
        return data.replace('pub(crate) struct Transfer', 'pub struct Transfer').replace('pub struct ClassicGpSpi {', 'pub struct ClassicGpSpi { pub wire: Option<Transfer>, pub wire_eof: u32,').replace('pending: None,', 'pending: None, wire: None, wire_eof: 0,').replace('if self.pending.is_some() { USR }', 'if self.pending.is_some() || self.wire.is_some() { USR }')
    if path == 'esp32/src/bus.rs':
        start = data.index('    fn run_gp_spi(')
        a = data.index('            let rx = if self.board.uses_spi_pins()', start)
        return data[:start] + '''
    pub fn prelude_pins(&self) -> esp_soc::board::SpiPins {
        let gpio = &self.periph.gpio;
        let (clk, out, input, cs) = crate::spi::signals(2);
        esp_soc::board::SpiPins { sclk: gpio.output_pins(clk), mosi: gpio.output_pins(out),
            miso: gpio.input_pin(input), cs: gpio.output_pins(cs[0]) }
    }
    pub fn prelude_complete(&mut self, rx: &[u8]) {
        if let Some(t) = self.periph.spi[0].wire.take() {
            let mut eof = 0;
            if t.dma_rx && t.rx_len != 0 {
                let link = self.periph.spi[0].dma_links().1;
                match self.dma_write_chain(link, rx) {
                    Some(last) => eof = last,
                    None => self.periph.spi[0].dma_fault(false),
                }
            }
            let cs = t.cs;
            let out = self.periph.spi[0].wire_eof;
            self.periph.spi[0].finish(t, rx, out, eof);
            if let Some((i, polarity)) = cs {
                self.periph.gpio.set_output_signal(crate::spi::signals(2).3[i], !polarity, true);
            }
            self.irq_dirty = true;
        }
    }
''' + data[start:a] + '''
            if index == 0 {
                self.periph.spi[0].wire = Some(transfer);
                self.periph.spi[0].wire_eof = out_eof;
                self.periph.gpio.gpio.pads_dirty = true;
                continue;
            }
''' + data[a:]
    return data


def c5(stage):
    # C5 uses the same separate 32-bit IN/OUT link address registers as
    # P4 AHB-DMA (IDF soc/esp32c5/register/soc/ahb_dma_reg.h).
    upstream = (stage/'esp32p4/src/periph.rs').read_text()
    dma = upstream[upstream.index('pub struct AhbDma'):upstream.index('/// The pins an SD bus')]
    path = stage/'esp32c5/src/periph.rs'
    data = path.read_text().replace('pub struct Peripherals {', '''pub struct Peripherals {
    pub spi2: esp_periph::GpSpi,
    pub ahb: AhbDma,''').replace('gpio: GpioC5::new(),', '''gpio: GpioC5::new(),
            spi2: esp_periph::GpSpi::new().diverting_dma_rx(), ahb: AhbDma::new(),''').replace('    0x89 "SHA"', '''    0x80 "AHB_DMA" (ahb) => [74,75,76,NO_SOURCE,NO_SOURCE,71,72,73,NO_SOURCE,NO_SOURCE];
    0x81 "SPI2" (spi2) => [77];
    0x89 "SHA"''')
    path.write_text(data + '\nuse esp_periph::{gdma::Gdma, NO_SOURCE};\n' + dma)
    path = stage/'esp32c5/src/bus.rs'
    data = path.read_text().replace('self.periph.write32(a, v);', '''self.periph.write32(a, v);
        if a >> 13 == 0x6008_0000 >> 13 { self.prelude_spi(); }''')
    path.write_text(data + '''
impl SocBus {
    fn prelude_spi(&mut self) {
        if let Some(bits) = self.periph.spi2.dma_tx_pending {
            let Some(ch) = self.periph.ahb.gdma.out_channel_for(1) else { return };
            let c = &mut self.periph.ahb.gdma.out[ch];
            let mut mem = esp_periph::gdma::SramOut { base: SRAM_LOW, bytes: &mut self.sram, channel: c };
            let mut data = Vec::new();
            let result = esp_periph::gdma::gather_out(&mut mem, (bits as usize).div_ceil(8), &mut data);
            c.running = false;
            c.buf_pos = 0;
            match result {
                Ok(next) => { c.desc = next; c.int_raw |= 1 << 3; }
                Err(_) => { c.int_raw |= 1 << 2; self.periph.spi2.fail_dma_tx(); return; }
            }
            self.periph.spi2.complete_dma_tx(&data);
        }
        if let Some(t) = self.periph.spi2.take_transfer() {
            self.periph.spi2.wire = Some(t);
            self.periph.gpio.g.pads_dirty = true;
        }
    }
    pub fn prelude_pins(&self) -> esp_soc::board::SpiPins {
        let gpio = &self.periph.gpio.g;
        let mask = |sig| (0..29).filter(|&i| gpio.func_out_sel[i] & 511 == sig)
            .fold(0u64, |m, i| m | (1u64 << i));
        let q = gpio.func_in_sel[57];
        esp_soc::board::SpiPins { sclk: mask(56), mosi: mask(58),
            miso: (q & 0x180 == 0x100).then_some((q & 127) as u8), cs: mask(61) }
    }
    pub fn prelude_complete(&mut self, rx: &[u8]) {
        if let Some(t) = self.periph.spi2.wire.take() {
            self.periph.spi2.finish_transfer(t, rx);
            if let Some(data) = self.periph.spi2.dma_rx.take() {
                if let Some(ch) = self.periph.ahb.gdma.in_channel_for(1) {
                    let mut channel = self.periph.ahb.gdma.inp[ch];
                    let mut changed = false;
                    channel.receive(self, &data, Some(data.len() as u32), false, Self::is_periph, &mut changed);
                    self.periph.ahb.gdma.inp[ch] = channel;
                }
            }
            self.irq_dirty = true;
        }
    }
}
''')
