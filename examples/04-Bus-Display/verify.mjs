// Decode the actual saved drawing through the same read-only page adapter as
// the extension. The MQTT peer is in memory, and cannot send external traffic.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { examplePage } from '../../src/extension/build/tests/example-page.mjs';
import { OfflineBroker } from '../../src/extension/build/tests/mqtt-broker.mjs';
import { adjust } from '../../src/extension/src/adjustments.ts';
import { defaults } from '../../src/extension/src/circuit.ts';
import { bundledActions, exampleImage } from '../../src/extension/src/firmware-examples.ts';
import { targets } from '../../src/extension/src/firmware.ts';
import { defaultMqttConfig } from '../../src/extension/src/mqtt/config.ts';
import { createTimedRuntime } from '../../src/extension/src/timed-runtime.ts';
import { legacyEnvironment } from '../../src/kernel/sdk.ts';
import { installF429 } from '../../src/kernel/stm32f4/index.ts';

async function loadPage(disconnectGyro = false) {
  if (!legacyEnvironment.registry.list('device').includes('st.stm32f429ig.virtual.v1')) installF429();
  const { buildSourceSimulation } = await import('../../src/extension/src/source-simulation.ts');
  const { labNetwork } = await import('../../src/extension/src/lab-network.ts');
  const { parts, wires } = await examplePage('04-Bus-Display');
  if (disconnectGyro) {
    // Drop only the line segment at PB9 in this in-memory copy. R4 keeps
    // the gyro deselected, so the other SPI peripheral must keep working.
    const pb9 = parts.find(p => p.Designator === 'U1').pins.find(pin => pin.PinName === 'PB9');
    let removed = 0;
    for (const wire of wires) {
      const line = wire.getState_Line();
      const index = line.findIndex(([x, y, u, v]) => (x === pb9.X && y === pb9.Y) || (u === pb9.X && v === pb9.Y));
      if (index >= 0) {
        line.splice(index, 1);
        ++removed;
      }
    }
    assert.equal(removed, 1);
  }
  const wrap = item => Object.fromEntries(Object.entries(item).map(([key, value]) => ['getState_' + key, () => value]));
  const page = { documentType: 1, uuid: 'bus', tabId: 'bus', parentProjectUuid: 'project' };
  const items = parts.map(p => wrap({ ...p, UniqueId: 'lab-' + p.PrimitiveId }));
  const graph = labNetwork(wires.map(w => ({ line: w.getState_Line(), label: w.getState_Net() })));
  const components = Object.fromEntries(parts.map(p => ['lab-' + p.PrimitiveId, {
    props: { ...p.OtherProperty, Designator: p.Designator },
    pinInfoMap: Object.fromEntries(p.pins.map(pin => [pin.PinNumber, {
      number: pin.PinNumber, name: pin.PinName, net: graph.net(pin.X, pin.Y),
    }])),
  }]));
  const prior = globalThis.eda;
  globalThis.eda = {
    dmt_Project: { getCurrentProjectInfo: () => ({ uuid: 'project' }) },
    dmt_SelectControl: { getCurrentDocumentInfo: () => page },
    dmt_Schematic: { getAllSchematicPagesInfo: () => [{ uuid: 'bus', parentSchematicUuid: 'sch' }] },
    sch_ManufactureData: { getNetlistFile: () => new Blob([JSON.stringify({ components })]) },
    sch_PrimitiveComponent: {
      getAll: () => items,
      getAllPinsByPrimitiveId: id => parts.find(p => p.PrimitiveId === id).pins.map(wrap),
    },
    sch_PrimitiveWire: { getAll: () => wires },
    sch_PrimitiveAttribute: { getAll: () => [] },
  };
  try {
    return (await buildSourceSimulation(page)).board;
  } finally {
    if (prior === undefined) delete globalThis.eda;
    else globalThis.eda = prior;
  }
}

// Verify electrical connections, including inputs that can appear to work
// with missing pull-ups. Signal names can change when the host joins wires.
function verifyWiring(board) {
  const parts = new Map(board.parts.map(p => [p.ref, p]));
  const nets = ref => parts.get(ref).nets;
  const u = nets('U1');
  const [scl, sda, data, gyro] = [134, 135, 136, 137].map(n => u[n]);
  const [sck, mosi, miso, flash] = [75, 76, 77, 78].map(n => u[n]);
  const tx = u[99], idle = nets('MQ1')[4];
  assert.equal(parts.get('U1').pins.length, 12);
  assert.deepEqual([u[1], u[2], u[3]], ['3V3', '3V3', 'GND']);
  const signals = [scl, sda, data, gyro, sck, mosi, miso, flash, tx, idle];
  assert.ok(signals.every(net => net && !net.startsWith('\0')));
  assert.equal(new Set([...signals, '3V3', 'GND']).size, 12);
  const expected = {
    LX1: ['3V3', 'GND', scl, sda, 'GND'],
    LX2: ['3V3', 'GND', scl, sda, '3V3'],
    BP1: ['3V3', 'GND', scl, sda, 'GND', '3V3'],
    OLED1: ['GND', '3V3', scl, sda],
    TH1: ['3V3', data, 'GND'],
    GY1: ['3V3', 'GND', sck, mosi, miso, gyro],
    FL1: ['3V3', 'GND', sck, mosi, miso, flash, '3V3', '3V3'],
    MQ1: ['3V3', 'GND', tx, idle],
  };
  for (const [ref, pins] of Object.entries(expected))
    assert.deepEqual(pins.map((_, i) => nets(ref)[i + 1]), pins, ref + ' 接线');
  assert.deepEqual([...parts.keys()].filter(ref => /^R\d+$/.test(ref)).sort(), ['R1', 'R2', 'R3', 'R4', 'R5', 'R7']);
  for (const [ref, signal] of Object.entries({ R1: scl, R2: sda, R3: data, R4: gyro, R5: flash, R7: idle })) {
    assert.equal(parts.get(ref).props.Value, ref === 'R7' ? '10000Ω' : '4700Ω');
    assert.deepEqual([nets(ref)[1], nets(ref)[2]].sort(), ['3V3', signal].sort(), ref + ' 上拉');
  }
}

// Repack the source glyphs into the public row-major OLED pixel format.
const header = await readFile(new URL('firmware/dashboard.h', import.meta.url), 'utf8');
const glyph = new Map([[' ', [0, 0, 0, 0, 0]]]);
for (const match of header.matchAll(/\['(.)'\] = \{([0-9,]+)\}/g))
  glyph.set(match[1], match[2].split(',').map(Number));

function expectScreen(display, lines) {
  assert.ok(display.on);
  assert.equal(lines.length, 8);
  for (const [row, text] of lines.entries()) {
    const expected = Buffer.alloc(128);
    for (const [column, ch] of [...text].entries()) {
      assert.ok(glyph.has(ch) && column < 21);
      for (const [offset, pixels] of glyph.get(ch).entries()) {
        const x = column * 6 + offset;
        for (let bit = 0; bit < 7; bit++) {
          if (pixels & (1 << bit)) expected[bit * 16 + (x >> 3)] |= 128 >> (x & 7);
        }
      }
    }
    const actual = Buffer.from(display.pixels.slice(row * 128, row * 128 + 128));
    assert.deepEqual(actual, expected, 'OLED 行 ' + (row + 1) + ' ' + text);
  }
}

function advance(sim, us) {
  const end = us * sim.engine.clock.mhz;
  while (sim.cpu.cycles() < end) {
    const start = sim.cpu.cycles();
    sim.engine.runInterval(sim, (end - start) / (sim.engine.stepUs * sim.engine.clock.mhz), false);
    assert.ok(sim.cpu.cycles() > start && !sim.cpu.fault, sim.cpu.fault);
  }
  assert.equal(sim.cpu.cycles(), end);
}

export async function verifyBuses(asset) {
  const board = await loadPage();
  verifyWiring(board);
  const uid = ref => board.parts.find(p => p.ref === ref).uid;
  const option = exampleImage(bundledActions.buses, 'stm32f429ig', true);
  const image = targets.bind(board.mcu, option.title, await asset(option.asset));
  // Both the fault and the restored drawing run without network access.
  for (const fault of [true, false]) {
    const circuit = fault ? await loadPage(true) : board;
    const offline = await createTimedRuntime({ board: circuit, image, asset, electrical: defaults(), inputs: new Map(),
      mqttTransport: () => () => assert.fail('离线模式不应尝试连接外部服务器') });
    try {
      advance(offline, 1500000);
      const report = offline.engine.peripherals.connectors.get(uid('MQ1')).report();
      assert.ok(!report.connected && report.rxBytes > 0 && report.errors === 0);
      const sample = JSON.parse(offline.console.raw.trim().split('\n').at(-1));
      assert.deepEqual([sample.x_dps, sample.y_dps, sample.z_dps], fault ? [null, null, null] : [0, 0, 0]);
      expectScreen(offline.engine.peripherals.displays.get(uid('OLED1'))(), [
        'I2C 76:58 BP:25.0C', '23:300 5C:300 LX', 'P:101325 PA BUSY:08', 'DHT11 25C 55% SUM:50',
        fault ? 'SPI 00 X:-- DPS' : 'SPI D4 X:0.00 DPS', fault ? 'Y:-- Z:--' : 'Y:0.00 Z:0.00',
        'F:EF4016 BUSY:03/03', 'FF>A5/5A>A5>FF OK',
      ]);
      console.log('PASS buses', option.asset, fault ? 'PB9 open, gyro unavailable, flash OK' : 'offline startup, default OLED frame, no broker');
    } finally {
      offline.engine.stop();
      offline.cpu.free();
    }
  }
  const broker = new OfflineBroker();
  const config = { ...defaultMqttConfig(), mode: 'transparent', url: 'wss://broker.invalid:8084/mqtt',
    upTopic: 'prelude/04/telemetry', downTopic: 'prelude/04/unused', retain: true };
  const binding = { config, baud: 115200, access: { authorizedUrl: config.url } };
  const sim = await createTimedRuntime({ board, image, asset, electrical: defaults(), inputs: new Map(),
    mqtt: new Map([[uid('MQ1'), binding]]), mqttTransport: () => broker.transport });
  try {
    const settings = new Map(board.sensors.map(p => [p.uid, sim.sensorFor(p.uid).inputs.map(field => ({ ...field }))]));
    const set = (ref, name, value) => {
      const command = { type: 'input', uid: uid(ref), name, value };
      assert.equal(adjust(command, { session: sim, settings, board, variations: new Map(), record() {} }).kind, 'sensor');
    };
    const preset = JSON.parse(await readFile(new URL('../../src/examples/f429/sensor-buses/check.case.json', import.meta.url))).steps[0];
    for (const input of preset.inputs) set(input.uid, input.name, input.value);
    const screen = () => sim.engine.peripherals.displays.get(uid('OLED1'))();
    const version = (await readFile(new URL('firmware/version.txt', import.meta.url), 'utf8')).trim();
    const check = (lx, c, checksum) => {
      const line = sim.console.raw.trim().split('\n').at(-1);
      const received = new TextDecoder().decode(broker.retained.get(config.upTopic).payload);
      assert.equal(received, line, 'MQTT 发布应逐字节对应 UART 完整行');
      assert.deepEqual(JSON.parse(received), {
        fw: version, lx1: lx, lx2: 925, pa: 98050, bmp_c: 29.5, dht_c: c, rh: c ? 55 : null,
        x_dps: 87.5, y_dps: -43.75, z_dps: 17.5, jedec: 'EF4016', page_end: 165, page_start: 90, erased: 255,
      });
      expectScreen(screen(), [
        'I2C 76:58 BP:29.5C', '23:' + lx + ' 5C:925 LX', 'P:98050 PA BUSY:08',
        c ? 'DHT11 ' + c + 'C 55% SUM:' + checksum : 'DHT11 WAIT',
        'SPI D4 X:87.50 DPS', 'Y:-43.75 Z:17.50', 'F:EF4016 BUSY:03/03', 'FF>A5/5A>A5>FF OK',
      ]);
    };
    advance(sim, 500000);
    check(300, null);
    advance(sim, 1500000);
    check(300, 25, '50');
    set('LX1', 'illuminance', 450);
    set('TH1', 'temperature', 35);
    advance(sim, 2000000);
    check(450, 25, '50');
    advance(sim, 3500000);
    check(450, 35, '5A');
    const report = sim.engine.peripherals.connectors.get(uid('MQ1')).report();
    assert.ok(report.connected && report.rxBytes > 1000);
    assert.equal(report.errors, 0);
    assert.equal(report.txBytes, 0);
    assert.equal(report.events.filter(event => event.type === 'pub').length, 7);
    console.log('PASS buses', option.asset, 'OLED 4 frames, MQTT 7 packets, UART', report.rxBytes, 'bytes');
  } finally {
    sim.engine.stop();
    sim.cpu.free();
  }
}
