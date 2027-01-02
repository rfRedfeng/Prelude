"""Add UHCI0 to the pinned esp32sim staging tree. Never modify the vendor archive.

ESP-IDF v5.5.6 (S31 v6.1): soc/<chip>/register/soc/{reg_base,uhci_reg}.h,
hal/<chip>/include/hal/uhci_ll.h and soc/<chip>/include/soc/gdma_channel.h
(v6.1 esp_hal_dma). ESP32 has private links, not a GDMA peripheral selector.
"""
from pathlib import Path

HERE = Path(__file__).resolve().parent
# UHCI0, DMA page, channel bank, SRAM region, byte offset, UHCI trigger
MEMORY = {
    "esp32":   (0x3ff54000, 0x3ff54000, None, None, 0, None),
    "esp32c3": (0x60014000, 0x6003f000, "periph.gdma.gdma", "sram", 0x4000, 2),
    "esp32s3": (0x60014000, 0x6003f000, "periph.gdma", "sram", 0x8000, 2),
    "esp32c5": (0x60005000, 0x60080000, "periph.ahb.gdma", "sram", 0, 2),
    "esp32c6": (0x60005000, 0x60080000, "periph.gdma.gdma", "sram", 0, 2),
    "esp32p4": (0x500df000, 0x50085000, "periph.ahb_dma.gdma", "l2mem", 0, 2),
    "esp32s31": (0x20398000, 0x20343000, "inner.ahb_dma.gdma", "inner.sram", 0, 0),
}


def patch(stage, chip):
    base, dma, bank, memory, offset, trigger = MEMORY[chip]
    classic, s31, fifo = chip == "esp32", chip == "esp32s31", chip in ("esp32c3", "esp32s3")
    folder = stage / chip / 'src'
    def edit(name, old, new):
        p = folder / (name + '.rs')
        text = p.read_text()
        if text.count(old) != 1:
            raise ValueError((chip, name, old))
        p.write_text(text.replace(old, new))

    page = f'addr & !0xfff == {base:#x}'
    extra = 'pub prelude_uhci: [u32; 64], pub prelude_rx: Vec<u8>,'
    edit('periph', 'pub struct Peripherals {', 'pub struct Peripherals { ' + extra)
    init = 'uart0: new_uart(),' if s31 else 'uart: [\n' if classic else 'uart: [Uart::new('
    edit('periph', init, 'prelude_uhci: [0; 64], prelude_rx: Vec::new(), ' + init)
    if s31:
        rd = 'fn read_modelled(&mut self, address: u32, bytes: usize) -> Result<u32, Fault> {'
        wr = 'fn write_modelled(&mut self, address: u32, value: u32, bytes: usize) -> Result<(), Fault> {'
        edit('bus', rd, rd + f' if address & !0xfff == {base:#x} {{ return Ok(self.periph.prelude_uhci[((address & 255)/4) as usize]); }}')
        edit('bus', wr, wr + f' if address & !0xfff == {base:#x} {{ self.periph.prelude_uhci[((address & 255)/4) as usize]=value; return Ok(()); }}')
        hook = 'fn deliver_board_events(&mut self, address: u32) {'
        edit('soc', hook, hook + f' if address & !0xfff == {dma:#x} {{ self.prelude_uhci_tx(); }}')
    else:
        rd = 'pub fn read32(&mut self, addr: u32) -> u32 {'
        wr = 'pub fn write32(&mut self, addr: u32, ' + ('mut ' if classic else '') + 'v: u32)' + (' -> bool' if chip == 'esp32c3' else '') + ' {'
        edit('periph', rd, rd + ' if ' + page + ' { return self.prelude_uhci[((addr & 255)/4) as usize]; }')
        edit('periph', wr, wr + ' if ' + page + ''' {
            let slot = ((addr & 255)/4) as usize;
            if slot == 4 { self.prelude_uhci[1] &= !v; }
            else { self.prelude_uhci[slot] = v; }
            if slot == 0 && v & 1 != 0 { self.prelude_rx.clear(); }
            return''' + (' false' if chip == 'esp32c3' else '') + '; }')
        hook = 'if self.periph.write32(a, v) { self.pins_active = self.pins_active(); }' if chip == 'esp32c3' else 'self.periph.write32(a, v);'
        edit('bus', hook, hook + f'\n        if a & !0xfff == {dma:#x} {{ self.prelude_uhci_tx(); }}')
    if classic:
        source = (HERE/'uhci_classic.rs').read_text()
    else:
        source = (HERE/'uhci.rs').read_text()
        for key, value in {
            'BANK': bank, 'TRIGGER': str(trigger), 'PERIPH': 'inner.periph' if s31 else 'periph',
            'RAM': memory, 'SKIP': str(offset),
            'BASE': {'esp32c3':'DRAM_LOW', 'esp32s3':'DRAM_LOW', 'esp32s31':'0x2f00_0000', 'esp32p4':'L2MEM_LOW'}.get(chip,'SRAM_LOW'),
            'IO': '|a| a >> 24 == 0x20' if s31 else 'Self::is_periph',
            'LENGTH': '32' if chip == 'esp32s3' else '31',
            'ATTACHED': 'conf & 8 != 0' if chip in ('esp32c3','esp32s3','esp32c6') else '(conf >> 2) & 7 == 1',
            'ROOM': 'self.periph.uart[1].wire_room()' if fifo else '4096usize.saturating_sub(' +
                    ('self.inner.periph.uart1' if s31 else 'self.periph.uart[1]')+'.tx_out.len())',
            'SEND': 'self.periph.uart[1].wire_dma(data);' if fifo else
                    ('self.inner.periph.uart1' if s31 else 'self.periph.uart[1]')+'.tx_out.extend(data);',
        }.items():
            source = source.replace('@'+key+'@', value)
    with (folder / ('soc.rs' if s31 else 'bus.rs')).open('a') as f:
        f.write('\n' + source)
