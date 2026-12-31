from i2c_patch import install


def prepare(stage):
    def patch(name, changes):
        path = stage/name
        data = path.read_text()
        for a, b in changes:
            if data.count(a) != 1:
                raise ValueError((name, a))
            data = data.replace(a, b)
        path.write_text(data)

    install(patch)
    # IDF splits STOP into a second transaction on classic. The live bus
    # deliberately holds SCL low between END and STOP.
    patch("esp32/src/periph.rs", [("if self.gpio.signal_input(scl) != Some(true) || self.gpio.signal_input(sda) != Some(true) {", "if bus != 0 && (self.gpio.signal_input(scl) != Some(true) || self.gpio.signal_input(sda) != Some(true)) {")])
    patch('esp32c5/src/periph.rs', [
        ('pub spi2: esp_periph::GpSpi,', 'pub spi2: esp_periph::GpSpi, pub i2c: esp_periph::i2c::I2c,'),
        ('spi2: esp_periph::GpSpi::new()', 'i2c: esp_periph::i2c::I2c::new(), spi2: esp_periph::GpSpi::new()'),
        ('0x81 "SPI2"', '0x04 "I2C0" (i2c) => [56];\n    0x81 "SPI2"'),
    ])
    patch('esp32p4/src/periph.rs', [
        ('pub i2c1: esp_periph', 'pub i2c: esp_periph::i2c::I2c, pub i2c1: esp_periph'),
        ('i2c1: esp_periph::i2c::I2c::new()', 'i2c: esp_periph::i2c::I2c::new(), i2c1: esp_periph::i2c::I2c::new()'),
        ('0x500c5 "I2C1"', '0x500c4 "I2C0" (i2c) => [44];\n    0x500c5 "I2C1"'),
    ])
    patch('esp32s31/src/pads.rs', [
        ('pub spi_q: u32,', 'pub spi_q: u32, pub inputs: [u32; 512],'),
        ('spi_q: 0,', 'spi_q: 0, inputs: [0; 512],'),
        ('if address == GPIO_BASE + 0x2f4 + 54*4 { return Ok(self.spi_q); }', 'if (GPIO_BASE+0x2f4..GPIO_BASE+0xaf4).contains(&address) { return Ok(self.inputs[((address-GPIO_BASE-0x2f4)/4) as usize]); }'),
        ('if address == GPIO_BASE + 0x2f4 + 54*4 { self.spi_q = value; return Ok(()); }', 'if (GPIO_BASE+0x2f4..GPIO_BASE+0xaf4).contains(&address) { let i=((address-GPIO_BASE-0x2f4)/4) as usize; self.inputs[i]=value; if i==54 { self.spi_q=value; } return Ok(()); }'),
    ])
    patch('esp32s31/src/periph.rs', [
        ('pub uart0: Uart,', 'pub uart0: Uart, pub uart1: Uart,'),
        ('uart0: new_uart(),', 'uart0: new_uart(), uart1: new_uart(),'),
    ])
    patch('esp32s31/src/bus.rs', [
        ('Irqs { uart: self.uart_irq(),', 'Irqs { uart1: self.periph.uart1.irq(), uart: self.uart_irq(),'),
    ])
    path = stage/'esp32s31/src/bus.rs'
    data = path.read_text()
    marker = 'if let Some(o) = offset(address, UART0_BASE, bytes, UART_SIZE) {'
    before, middle, after = data.split(marker)
    prefix = 'if let Some(o) = offset(address, UART0_BASE + 0x1000, bytes, UART_SIZE) {'
    path.write_text(before + prefix + 'return Ok(self.periph.uart1.read(o as u32)); }\n' + marker + middle + prefix + 'self.periph.uart1.write(o as u32,value); return Ok(()); }\n' + marker + after)
    patch('esp32s31/src/interrupts.rs', [
        ('pub uart: bool,', 'pub uart: bool, pub uart1: bool,'),
        ('[(usize, bool); 61] { [(UART0_SOURCE, self.uart)', '[(usize, bool); 62] { [(UART0_SOURCE+1, self.uart1), (UART0_SOURCE, self.uart)'),
    ])
    for chip in ('esp32', 'esp32c5', 'esp32c6', 'esp32p4', 'esp32s31'):
        if chip in ("esp32c5","esp32c6","esp32p4"):
            patch(chip+"/src/bus.rs", [("pub(crate) uart_busy: bool,", "pub uart_busy: bool,")])
        if chip == "esp32c6":
            patch(chip+"/src/periph.rs", [('0x04 "I2C0" optional (i2c)', '0x04 "I2C0" (i2c)')])
        s31 = chip == 'esp32s31'
        i2c = 'self.inner.i2c[0]' if s31 else 'self.periph.i2c' + ('[0]' if chip == 'esp32' else '')
        uart = 'self.inner.periph.uart1' if s31 else 'self.periph.uart[1]'
        event = i2c + '.wire_event != 0 || !' + uart + '.tx_out.is_empty() || '
        for file, method in [('soc', 'take_host_event(&mut self)'), ('soc' if s31 else 'bus', 'block_break(&self)')]:
            marker = 'fn ' + method + ' -> bool {'
            patch(chip+'/src/'+file+'.rs', [(marker, marker + ' ' + event)])


def wire(here, key):
    classic = key == 'classic'
    s31 = key == 's31'
    uart = 'inner.periph.uart1' if s31 else 'periph.uart[1]'
    i2c = 'inner.i2c[0]' if s31 else 'periph.i2c[0]' if classic else 'periph.i2c'
    if s31:
        routes = '''
        let g = &m.bus.inner.pads;
        let output = |sig| (0..62).filter(|&i| g.routed_signal(i)==Some((sig,false))).fold(0u64,|v,i| v|1u64<<i);
        let input = |sig: usize| { let q=g.inputs[sig]; (q&0x300==0x200).then_some(q as u8) };
        let (tx,rx,baud)=(output(13),input(13),m.bus.inner.periph.uart1.baud(1<<20,0));
'''
    elif classic:
        routes = '''
        let g=&m.bus.periph.gpio;
        let output=|sig| (0..34).filter(|&i| g.gpio.func_out_sel[i]&511==sig).fold(0u64,|v,i| v|1u64<<i);
        let input=|sig| g.input_pin(sig);
'''
    else:
        gpio = 'gpio' if key == 'c6' else 'gpio.g'
        mask = 127 if key == 'c5' else 63
        routes = f'''
        let g=&m.bus.periph.{gpio};
        let output=|sig| (0..{29 if key=='c5' else 31 if key=='c6' else 55}).filter(|&i| g.func_out_sel[i]&511==sig).fold(0u64,|v,i| v|1u64<<i);
        let input=|sig: usize| {{let q=g.func_in_sel[sig]; (q&{(mask+1)*3}=={(mask+1)*2}).then_some((q&{mask}) as u8)}};
'''
        if key.startswith('p4'):
            routes += 'let (tx,rx,baud)=(output(13),input(13),m.bus.periph.uart[1].baud(1<<20,0));'
    if not s31 and not key.startswith('p4'):
        routes += 'let route=m.bus.periph.uart_route(1); let (tx,rx,baud)=(route.tx_pins,route.rx_pin,route.baud);'
    scl = {'classic':29,'c5':46,'c6':45}.get(key,68)
    routes += f'let (scl,sda,scli,sdai)=(output({scl}),output({scl+1}),input({scl}),input({scl+1}));'
    return (here/'wire.rs').read_text().replace('@I2C@', i2c).replace('@UART@',uart).replace('@ROUTES@',routes)
