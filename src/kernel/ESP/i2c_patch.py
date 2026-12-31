def install(patch):
    patch('esp-periph/src/i2c.rs', [
        ('    nack: bool,', '    pub nack: bool,\n    pub wire_busy: bool, pub wire_event: u32,'),
        ('expect_addr: false, nack: false,', 'expect_addr: false, nack: false, wire_busy: false, wire_event: 0,'),
        ('    tx: VecDeque<u8>,', '    pub tx: VecDeque<u8>,'),
        ('    rx: VecDeque<u8>,', '    pub rx: VecDeque<u8>,'),
        ('self.is_active() as u32', 'self.wire_busy as u32'),
        ('    pub fn reset(&mut self) {', '    pub fn reset(&mut self) { self.wire_busy = false; self.wire_event = 2;'),
        ('if reset { self.idle();', 'if reset { self.wire_busy = false; self.wire_event = 2; self.idle();'),
        ('if v & (1 << 5) != 0 { self.run(); }', '''if v & (1 << 5) != 0 && !self.wire_busy {
                        self.wire_busy = true; self.wire_event |= 1; self.nack = false;
                    }'''),
        ('0x80 if $n == 8 => self.regs.write(off, v & !1),',
         '0x80 if $n == 8 => { self.regs.write(off, v); if v & 1 != 0 { self.wire_event |= 4; } },'),
        ('    fn op(&self) -> u32 {', '''    pub fn done(&mut self, i: usize) {
            if i < $n { self.program.cmd[i] |= 1 << 31; }
        }
        fn op(&self) -> u32 {'''),
        ('    fn run(&mut self) {', '    #[allow(dead_code)]\n    fn run(&mut self) {'),
    ])
