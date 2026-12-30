import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fixture, pin, symbols } from '../../extension/build/tests/fixture.mjs';
import { convert } from '../../extension/src/board.ts';
import { Simulation } from '../../extension/src/session.ts';

// Independent solver characterization, with a real C3 firmware image.
// This circuit is a resistive test fixture, not a converted customer design.
test('C3 推挽输出经 30 Ω 驱动负载，上游 Probe 与插件直流模型交叉核对',
  { skip: !process.env.COSIM_PORT_TEST }, async () => {
    const { default: loadKernel } = await import('../../lab/sheet/sim.mjs');
    const { default: init, WasmEmulator } = await import('../../lab/spice-mcu/emu/esp_emu.js');
    await init({ module_or_path: readFileSync('lab/spice-mcu/emu/esp_emu_bg.wasm') });
    const kernel = await loadKernel({ wasmBinary: readFileSync('lab/sheet/sim.wasm') });
    const page = fixture();
    pin(page, 'R1', 1).net = 'GND';
    pin(page, 'U9', 15).net = 'GND';
    pin(page, 'U9', 17).net = '3V3';
    const board = convert(symbols(page), page.components, []);
    const parts = [
      '<circuit version="1.2.0-RC1" rev="2300" stepSpeed="50" NLsteps="100000" reaStep="10000000" animate="0">',
      '<item itemtype="Ammeter" uid="Ammeter-1"/>',
    ];
    function add(id, props = '') {
      parts.push(`<item itemtype="${id.split('-')[0]}" CircId="${id}" mainComp="false" label="${id}" ${props}/>`);
    }
    add('Rail-2', 'Voltage="0 V"');
    add('Resistor-3', 'Resistance="30 Ω"');
    add('Resistor-4', 'Resistance="330 Ω"');
    add('Ground-5');
    add('Probe-7', 'voltMes="Resistor-4-lPin"');
    add('Probe-9', 'voltMes="Resistor-3-lPin"');
    let id = 10;
    function link(a, b) {
      const wire = 'Wire-' + id++;
      add(wire);
      for (const [end, side] of [[a, 'lPin'], [b, 'rPin']]) {
        parts.push(`<item itemtype="Connector" uid="Connector-${id++}" startpinid="${wire}-${side}" endpinid="${end}"/>`);
      }
    }
    link('Rail-2-outnod', 'Resistor-3-lPin');
    link('Resistor-3-rPin', 'Resistor-4-lPin');
    link('Resistor-4-rPin', 'Ground-5-Gnd');
    parts.push('</circuit>');
    assert.equal(kernel.ccall('loadCircuitFromFile', 'number', ['string', 'string'], ['port.sim', parts.join('\n')]), 0);
    const cpu = new WasmEmulator('esp32c3');
    kernel._startSimulation();
    try {
      const sim = new Simulation(board, cpu, readFileSync('lab/spice-mcu/leds.bin'));
      for (const [pressed, r] of [[false, 330], [true, 330], [true, 1000], [false, 1000]]) {
        if (sim.closed.has('instance-K1') !== pressed) sim.toggle('instance-K1');
        sim.sync({ vdd: 3.3, resistance: new Map([['instance-R1', r]]) });
        for (let n = 0; n < 3; n++) sim.advance();
        const port = sim.state.ports.get(4);
        assert.equal(port.drive, pressed ? 3.3 : 0);
        for (const args of [['Rail-2', 'Voltage', port.drive + ' V'], ['Resistor-4', 'Resistance', r + ' Ω']]) {
          assert.equal(kernel.ccall('updateCircuitData', 'number', ['string', 'string', 'string'], args), 1);
        }
        for (let n = 0; n < 12; n++) kernel._stepSimulation();
        const frame = JSON.parse(kernel.ccall('getSimulationData', 'string', [], []));
        const read = key => Number(frame[key].at(-1)[1]);
        const volts = read('Probe-7-Resistor-4-lPin');
        const ma = read('Wire-13') * 1000;
        assert.ok(Math.abs(read('Probe-9-Resistor-3-lPin') - port.drive) < 1e-5);
        assert.ok(Math.abs(volts - port.volts) < 1e-5);
        assert.ok(Math.abs(ma - port.ma) < 1e-4);
        console.log('IO4', port.drive, 'V →', r, 'Ω', volts, 'V', ma, 'mA');
      }
    } finally {
      cpu.free();
      kernel._stopSimulation();
    }
  });

// Optional local integration. Capture an actual paired page and its launch
// netlist, with a native probe and CH1 both on the GPIO6 pull-up node.
test('独立仿真图的 GPIO6、原版求解器、固件读回和示波器通道共用时间',
  { skip: !process.env.COSIM_GPIO_XML }, async () => {
    const { default: loadKernel } = await import('../../lab/sheet/sim.mjs');
    const { default: init, WasmEmulator } = await import('../../lab/spice-mcu/emu/esp_emu.js');
    const { coordinate } = await import('../../extension/src/coordinator.ts');
    const { plan } = await import('../../extension/src/devices.ts');
    const { PortEngine } = await import('../../extension/src/port-engine.ts');
    const { planSession, runInterval } = await import('../../extension/src/port-session.ts');
    const s = JSON.parse(readFileSync(process.env.COSIM_SHT_PAGE)).value;
    const t = JSON.parse(readFileSync(process.env.COSIM_SHT_TARGET)).value;
    const source = convert(s.parts.map(({ uid, pos: [ref, x, y, pins, rotation, mirror] }) => ({
      uid, id: uid, ref, x, y, rotation, mirror, pins: pins.map(([number,,x,y]) => ({number,x,y})),
    })), s.components, s.wires.map(([line, net]) => ({line, net})));
    const board = coordinate(source, plan(source).devices,
      t.items.map(item => ({...item, device: item.component.uuid, symbol: item.symbol.uuid})), t.wires);
    const xml = readFileSync(process.env.COSIM_GPIO_XML, 'utf8');
    const resistorOrder = t.items.filter(p => p.model === 'Resistor').map(p => p.uid);
    const circuit = planSession({board, resistorOrder, measured: [6], connected: true, paused: true, xml});
    const load = board.resistors.find(p => p.nets.includes(board.gpio.get(6)));
    assert.equal(load.ohms, 10000);
    const image = readFileSync(process.env.COSIM_GPIO_BIN);
    await init({module_or_path: readFileSync('lab/spice-mcu/emu/esp_emu_bg.wasm')});
    const cpu = new WasmEmulator('esp32c3');
    const kernel = await loadKernel({wasmBinary: readFileSync('lab/sheet/sim.wasm'), locateFile: path => path});
    const engine = new PortEngine(kernel, cpu, image, circuit);
    const session = new Simulation(board, cpu, image, undefined, engine);
    try {
      const capture = count => {
        const frames = runInterval(session, count);
        assert.equal(cpu.cycles(), engine.elapsedPs / 1e6 * cpu.cycles_per_us());
        const pin = circuit.drivers.find(d => d.io === 6).probe.slice('Probe-1-'.length);
        const probes = Object.keys(frames).filter(k => k.endsWith(pin));
        assert.equal(probes.length, 2);
        assert.deepEqual(frames[probes[0]], frames[probes[1]]);
        assert.equal(frames[probes[0]].length, count);
        return frames[probes[0]];
      };
      const original = capture(600);
      assert.equal(original[0][1], 3.3);
      assert.ok(Math.abs(original[10][1] - 0.00987) < 1e-5);
      assert.equal(original[201][0] - original[1][0], 2e9);
      engine.paused = true;
      const frozen = cpu.cycles();
      assert.deepEqual(runInterval(session, 128), {});
      assert.equal(cpu.cycles(), frozen);
      engine.setLoad(load.uid, 330);
      engine.paused = false;
      const stronger = capture(600);
      assert.ok(Math.abs(stronger[10][1] - 0.275) < 1e-4);
      assert.equal(stronger[110][1], 3.3);
      assert.match(session.uart, /^01010101010/);
      // Simulation-only fault injection. Force the voltage high despite a
      // low output latch, then recover without resetting or replacing the CPU.
      engine.setLoad(load.uid, 10);
      const fault = capture(600);
      assert.ok(Math.abs(fault[10][1] - 2.475) < 1e-4);
      assert.match(session.uart, /11111$/);
      engine.setLoad(load.uid, 10000);
      capture(600);
      assert.match(session.uart, /01010$/);
      assert.throws(() => session.advance(), /时钟/);
      assert.throws(() => session.sync(), /估算/);
    } finally {
      engine.stop();
      cpu.free();
    }
  });
