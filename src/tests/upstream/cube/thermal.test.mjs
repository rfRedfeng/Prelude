import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import test from 'node:test';
import { bootMachine } from '../../../kernel/stm32/machine/st.ts';
import { event } from '../../../kernel/port.ts';
import { Sht31, bindSht31 } from '../../../core/devices/sht31.ts';
import { Ssd1306 } from '../../../core/devices/ssd1306.ts';
import { createI2cSink } from '../../../core/devices/i2c-sink.ts';
import { Network } from '../../../core/solver/network.ts';
import { PinChannel } from '../../../core/solver/pin-channel.ts';
import { Peripherals } from '../../../core/runtime/peripherals.ts';
import sht from '../../../sensor-sdk/examples/sht31.binding.json' with { type: 'json' };
import metadata from './thermal.json' with { type: 'json' };

const read = path => readFileSync(new URL('../../../' + path, import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const scl = 22, sda = 23;

test('CubeMX F103C8 · real GPIO open drain, SHT31, SSD1306, PWM, sensor and screen disconnects', async t => {
  const image = process.env.COSIM_CUBE_DIR
    ? readFileSync(resolve(process.env.COSIM_CUBE_DIR, 'thermal.bin')) : read('lab/upstream/cube/thermal.bin');
  assert.equal(digest(image), metadata.sha256);
  const cpu = await bootMachine(metadata.chip, image, async name => read('lab/debug-engines/' + name));
  t.after(() => cpu.free());
  const bus = new Peripherals();
  t.after(() => bus.stop());
  const mhz = cpu.cycles_per_us();
  const gpio = new PinChannel(new Map([[scl, 'SCL'], [sda, 'SDA']]), cpu);
  const resistors = ['SDA', 'SCL'].map(net => ({ uid: 'R' + net, ohms: 4700, nets: ['', net, '3V3'] }));
  const nodes = { nets: ['', 'SDA', 'SCL', 'sensor-data', 'display-data'] };
  const board = { parts: [nodes, ...resistors], sensors: [], switches: [], leds: [], resistors };
  const net = new Network(board, { vdd: 3.3, resistance: new Map() }, mhz);
  const panel = new Ssd1306();
  const sink = createI2cSink({ ref: 'OLED', sda: 'display-data', scl: 'SCL', address: 0x3c, target: panel });
  bus.install('OLED', sink);
  const sensor = new Sht31(sht, { addr: 0x44, pins: { SDA: 0, SCL: 1 } }, mhz);
  const nets = [''];
  const wiring = { SDA: 'sensor-data', VDD: '3V3', ADDR: 'GND', NRESET: '3V3' };
  for (const { number, role } of sht.pins) nets[number] = wiring[role] ?? role;
  bindSht31(bus, { uid: 'S', ref: 'S', profile: sht.id, nets }, sensor, () => sht);

  let sensorLink = true, panelLink = true, stretched = false;
  const contacts = new Set();
  function settle() {
    const now = cpu.cycles();
    for (let i = 0; i < 5; ++i) {
      const branches = [];
      if (sensorLink) branches.push({ a: 'SDA', b: 'sensor-data', r: 0.05, drop: 0 });
      if (panelLink) branches.push({ a: 'SDA', b: 'display-data', r: 0.05, drop: 0 });
      gpio.stamp(branches);
      bus.stamp(branches);
      net.drive(branches, contacts, now);
      if (!bus.observe(now, net)) {
        gpio.sample(net, now);
        if (sensor.sclLow && !cpu.pad(scl).low && !net.digital('SCL')) stretched = true;
        return;
      }
    }
    assert.fail('I²C bus did not settle');
  }

  const rises = [], falls = [];
  let last = false;
  function cycle(expected, led) {
    settle();
    const deadline = cpu.cycles() + 150_000 * mhz;
    let uart = '';
    while (cpu.cycles() < deadline && !/OLED (?:N?ACK)\r\n$/.test(uart)) {
      const then = cpu.cycles();
      const limit = Math.min(deadline, bus.next);
      const flags = cpu.run(limit);
      assert.ok(cpu.cycles() > then && cpu.cycles() <= limit);
      assert.equal(flags & event.stopped, 0);
      if ((flags & event.pads) || cpu.cycles() === bus.next) settle();
      const pwm = cpu.pad(6).high;
      if (last !== pwm) (pwm ? rises : falls).push(cpu.cycles() / mhz);
      last = pwm;
      uart += cpu.uart();
    }
    t.diagnostic(Math.round(cpu.cycles() / mhz) + ' µs · ' + uart.trim().replace('\r\n', ' / '));
    assert.equal(uart, expected + '\r\n');
    assert.equal(cpu.pad(5).high, led);
    assert.equal(cpu.pad(5).low, !led);
  }
  assert.ok(sensor.set('temperature', 30));
  cycle('SHT31 ACK T=30.00 C LED=ON\r\nOLED ACK', true);
  assert.equal(cpu.debug.registers().HCLK, metadata.hz);
  for (const id of [scl, sda]) {
    assert.deepEqual(cpu.pinConfiguration(id), { mode: 'output', type: 'open-drain' });
    assert.equal(cpu.pad(id).high, false);
    assert.equal(cpu.pad(id).low, false);
  }
  assert.ok(stretched);
  const first = panel.snapshot();
  assert.equal(first.on, true);
  assert.deepEqual(first.warnings, []);
  const kitten = read('examples/display/cat/kitten.h');
  assert.equal(digest(kitten), metadata.source['examples/display/cat/kitten.h']);
  const artwork = [...kitten.toString().matchAll(/0x([0-9a-f]{2})/gi)].slice(0, 1024).map(m => parseInt(m[1], 16));
  assert.equal(artwork.length, 1024);
  const columns = pixels => Array.from({ length: 1024 }, (_, i) => {
    let c = 0;
    for (let y = 0; y < 8; ++y) {
      const bit = ((i >> 7) * 8 + y) * 128 + i % 128;
      if (pixels[bit >> 3] & (128 >> (bit % 8))) c |= 1 << y;
    }
    return c;
  });
  const initial = columns(first.pixels);
  assert.deepEqual(initial.slice(28), artwork.slice(28));
  assert.deepEqual(initial.slice(0, 7), [34,42,62,0,62,34,62]); // 30
  const writes = sink.writes;
  assert.ok(sensor.set('temperature', 29));
  cycle('SHT31 ACK T=29.00 C LED=ON\r\nOLED ACK', true);
  assert.equal(sink.writes - writes, 36); // 2 control bytes, 6 address bytes and a 28-byte overlay.
  assert.deepEqual(columns(panel.snapshot().pixels).slice(0, 7), [58,42,46,0,46,42,62]);
  assert.ok(sensor.set('temperature', 28));
  cycle('SHT31 ACK T=28.00 C LED=OFF\r\nOLED ACK', false);
  assert.equal(sensor.reads, 3);
  panelLink = false;
  assert.ok(sensor.set('temperature', 32));
  cycle('SHT31 ACK T=32.00 C LED=ON\r\nOLED NACK', true);
  sensorLink = false;
  cycle('SHT31 NACK LED=OFF\r\nOLED NACK', false);
  assert.equal(sensor.reads, 4);
  sensorLink = true;
  assert.ok(sensor.set('temperature', -5.25));
  cycle('SHT31 ACK T=-5.25 C LED=OFF\r\nOLED NACK', false);
  assert.equal(sensor.reads, 5);
  panelLink = true;
  assert.ok(sensor.set('temperature', 30));
  cycle('SHT31 ACK T=30.00 C LED=ON\r\nOLED ACK', true);
  assert.deepEqual(panel.snapshot().pixels, first.pixels);
  sensorLink = false;
  cycle('SHT31 NACK LED=OFF\r\nOLED ACK', false);
  assert.deepEqual(columns(panel.snapshot().pixels).slice(0, 7), [8,8,8,0,8,8,8]);
  assert.equal(sensor.reads, 6);
  sensorLink = true;
  assert.ok(sensor.set('temperature', 29));
  cycle('SHT31 ACK T=29.00 C LED=OFF\r\nOLED ACK', false);
  assert.equal(sensor.reads, 7);
  assert.ok(rises.length > 40);
  for (let i = 1; i < rises.length - 1; ++i) {
    assert.ok(Math.abs(rises[i+1] - rises[i] - 1000) <= 1);
    assert.ok(Math.abs(falls[i] - rises[i] - 250) <= 1);
  }
});
