// Included in esp_periph::uart in the staged copy. Only UART1 is attached
// to the schematic. UART0 (boot log) and S3 UART2 keep their original path.
// ESP-IDF v5.5.6, components/soc/{esp32c3,esp32s3}/register/soc/uart_reg.h
// and components/hal/{esp32c3,esp32s3}/include/hal/uart_ll.h.
#[derive(Default)]
pub struct WireTx {
    enabled: bool,
    fifo: VecDeque<u8>,
    busy: bool,
    pub tx_pins: u64,
    pub rx_pin: Option<u8>,
    pub event: u32,
}

impl Uart {
    pub fn wire_room(&self) -> usize { 4096usize.saturating_sub(self.wire.fifo.len()) }

    pub fn wire_dma(&mut self, bytes: Vec<u8>) {
        self.wire.fifo.extend(bytes);
        self.int_raw &= !INT_TX_DONE;
        if !self.wire.busy { self.wire.event |= 1; }
        self.refresh_tx_empty();
    }

    pub fn new_wire(layout: UartLayout) -> Self {
        let mut u = Self::new(layout);
        u.wire.enabled = true;
        u.ram.write(0x20, 0x1c); // 8 data bits, no parity, 1 stop bit
        u.ram.write(0x24, 96 | (96 << layout.thrhd_mask.count_ones()));
        u.ram.write(0x78, (3 << 24) | (1 << 22)); // TX/RX and UART clocks enabled
        u
    }

    fn refresh_tx_empty(&mut self) {
        if !self.wire.enabled { return; }
        let mask = self.layout.thrhd_mask;
        let threshold = (self.ram.read(0x24) >> mask.count_ones()) & mask;
        if self.wire.fifo.len() < threshold as usize { self.int_raw |= INT_TXFIFO_EMPTY; }
        else { self.int_raw &= !INT_TXFIFO_EMPTY; }
    }

    fn wire_write(&mut self, off: u32, v: u32) {
        match off {
            0 => {
                if self.wire.fifo.len() >= 128 { return; }
                self.wire.fifo.push_back(v as u8);
                self.int_raw &= !INT_TX_DONE;
                // The host only needs a wake-up for the first character.
                // Subsequent FIFO writes do not start parallel transfers.
                if !self.wire.busy { self.wire.event |= 1; }
                self.refresh_tx_empty();
            }
            0x14 | 0x78 => self.wire.event |= 2, // CLKDIV, CLK_CONF
            0x20 => {
                self.wire.event |= 2;
                if v & (1 << 18) != 0 {
                    self.wire.fifo.clear();
                    self.wire.busy = false;
                    self.wire.event |= 4;
                    self.refresh_tx_empty();
                }
                if v & self.layout.rxfifo_rst != 0 { self.wire.event |= 8; }
            }
            _ => {}
        }
    }

    // At the end of the previous stop bit (or the initial TX kick), move
    // one character into the host's shift register. STATUS counts only
    // queued bytes. FSM_STATUS stays busy until that last bit is sent.
    pub fn wire_shift(&mut self) -> i32 {
        let next = self.wire.fifo.pop_front();
        if self.wire.busy && next.is_none() { self.int_raw |= INT_TX_DONE; }
        self.wire.busy = next.is_some();
        self.refresh_tx_empty();
        next.map_or(-1, i32::from)
    }

    pub fn wire_rx_sample(&mut self, byte: i32) {
        if byte < 0 { self.int_raw |= INT_FRM_ERR; }
        else { self.wire_input(&[byte as u8]); }
    }
}

#[cfg(test)]
mod wire_tests {
    use super::*;

    #[test]
    fn tx_fifo_threshold_and_stop_bit_are_distinct() {
        for (layout, shift) in [(UartLayout::C3, 9), (UartLayout::S3, 10)] {
            let mut uart = Uart::new_wire(layout);
            uart.write(0x24, 2 << shift);
            uart.write(0x0c, INT_TXFIFO_EMPTY | INT_TX_DONE);
            for value in 0..129 { uart.write(0, value); }
            assert!(uart.tx_out.is_empty(), "wire data must not enter the console");
            assert_eq!((uart.read(0x1c) >> 16) & 1023, 128);
            assert_eq!(std::mem::take(&mut uart.wire.event), 1);
            for value in 0..128 {
                assert_eq!(uart.wire_shift(), value);
                assert_eq!(uart.irq(), value >= 126);
                assert_eq!(uart.read(0x04) & INT_TX_DONE, 0);
                assert_ne!(uart.read(0x6c) & 0xf0, 0);
            }
            uart.write(0x0c, INT_TX_DONE);
            assert!(!uart.irq());
            assert_eq!(uart.wire_shift(), -1);
            assert!(uart.irq());
            assert_eq!(uart.read(0x6c) & 0xf0, 0);
            uart.write(0x10, INT_TX_DONE);
            assert!(!uart.irq());
        }
    }

    #[test]
    fn rx_framing_timeout_and_fifo_resets() {
        for (layout, enable) in [(UartLayout::C3, 21), (UartLayout::S3, 23)] {
            let mut uart = Uart::new_wire(layout);
            uart.write(0x24, 2 | 1 << enable);
            uart.write(0x0c, INT_RXFIFO_FULL | INT_RXFIFO_TOUT | INT_FRM_ERR);
            uart.wire_rx_sample(-1);
            assert_eq!(uart.read(8), INT_FRM_ERR);
            assert_eq!(uart.rx_pending(), 0);
            uart.write(0x10, INT_FRM_ERR);
            uart.wire_rx_sample(0xab);
            assert!(!uart.irq());
            let deadline = uart.input_deadline(160_000_000, Some(115200)).unwrap();
            uart.advance(deadline, 160_000_000, Some(115200));
            assert_eq!(uart.read(8), INT_RXFIFO_TOUT);
            assert_eq!(uart.read(0), 0xab);
            uart.write(0x10, INT_RXFIFO_TOUT);
            uart.write(0, 0xcd);
            uart.wire_rx_sample(0xef);
            uart.write(0x20, 0x1c | 1 << 18);
            assert_eq!(uart.wire_shift(), -1);
            assert_eq!(uart.rx_pending(), 1);
            uart.write(0x20, 0x1c | 1 << 17);
            assert_eq!(uart.rx_pending(), 0);
        }
    }
}
