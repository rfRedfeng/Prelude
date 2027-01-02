import assert from 'node:assert/strict';
import test from 'node:test';
import { createI2cSink } from '../../core/devices/i2c-sink.ts';
import { bindSht31, Sht31 } from '../../core/devices/sht31.ts';
import { Peripherals } from '../../core/runtime/peripherals.ts';
import { Network } from '../../core/solver/network.ts';
import sht31 from '../../sensor-sdk/examples/sht31.binding.json' with { type: 'json' };

// Only the controller's external drives are scripted. ACK and readback
// come from the solved circuit including both targets' actual pad stamps.
function circuit(t, { vdd = 3.3, pulls = ['D', 'C'] } = {}) {
  const bus = new Peripherals();
  t.after(() => bus.stop());
  const resistors = pulls.map(net => ({ uid: 'R' + net, ohms: 4700, nets: ['', '3V3', net] }));
  const board = {
    parts: [{ nets: ['', 'D', 'C'] }, ...resistors], resistors, sensors: [], switches: [], leds: [],
  };
  const net = new Network(board, { vdd, resistance: new Map() });
  const device = (uid, address) => {
    const frames = [];
    const sink = createI2cSink({
      ref: uid, address, sda: 'D', scl: 'C',
      target: {
        begin: () => frames.push([]),
        write: byte => frames.at(-1).push(byte),
      },
    });
    bus.install(uid, sink);
    return { sink, frames };
  };
  let now = 0;
  function drive(sda, scl, extra = []) {
    now++;
    for (let n = 0; n < 4; n++) {
      const branches = extra.slice();
      if (!sda) branches.push({ a: 'D', b: 'GND', r: 30, drop: 0 });
      if (!scl) branches.push({ a: 'C', b: 'GND', r: 30, drop: 0 });
      bus.stamp(branches);
      net.drive(branches, new Set(), now);
      if (!bus.observe(now, net)) {
        assert.equal(bus.observe(now, net), false, '重复采样不产生第二次应答或写入');
        return net.voltage('D', 'GND');
      }
    }
    assert.fail('同一时刻的应答未收敛');
  }
  function start() {
    drive(true, false);
    drive(true, true);
    drive(false, true);
    drive(false, false);
  }
  function stop() {
    drive(false, false);
    drive(false, true);
    drive(true, true);
  }
  function bit(value, extra) {
    drive(value, false, extra);
    drive(value, true, extra);
    drive(value, false, extra);
  }
  function octet(value) {
    for (let i = 7; i >= 0; i--) bit(value & (1 << i));
  }
  function send(value) {
    octet(value);
    drive(true, false);
    const level = drive(true, true);
    drive(true, false);
    return level !== null && level < 0.25 * vdd;
  }
  const measure = () => bus.measurements(net);
  return { bus, device, drive, start, stop, bit, octet, send, measure };
}

test('同一总线按七位地址写入，重复 START 切换实例，ACK 保留实际灌电流', t => {
  const { device, start, stop, send, octet, drive, measure } = circuit(t);
  const a = device('A', 0x3c), b = device('B', 0x27);
  start();
  octet(0x78);
  assert.equal(a.sink.transactions, 0);
  drive(true, false);
  const ack = drive(true, true);
  assert.ok(Math.abs(ack - 3.3 * 30 / 4730) < 1e-6);
  const rows = measure();
  const target = rows.find(r => r.uid === 'A' && r.path === 'SDA → VSS');
  assert.ok(Math.abs(target.ma - 3300 / 4730) < 1e-6);
  assert.ok(rows.every(r => r === target || r.ma === 0));
  assert.equal(a.sink.transactions, 1);
  assert.equal(a.sink.writes, 0);
  assert.ok(drive(true, false) > 3.29);
  for (const byte of [0, 0xff, 0x5a]) assert.ok(send(byte));
  start();
  assert.ok(send(0x4e));
  assert.ok(send(0x80));
  stop();
  assert.deepEqual(a.frames, [[0, 0xff, 0x5a]]);
  assert.deepEqual(b.frames, [[0x80]]);
  assert.equal(a.sink.writes, 3);
  assert.equal(b.sink.writes, 1);
  assert.equal(b.sink.transactions, 1);
  assert.ok(measure().every(r => r.ma === 0));
});

test('同线读 SHT31 状态不污染屏幕，随后的显示写入仍能收到应答', t => {
  const { bus, device, drive, start, stop, bit, send, measure } = circuit(t);
  const { sink, frames } = device('A', 0x3c);
  const nets = [''];
  const wiring = { SDA: 'D', SCL: 'C', VDD: '3V3', ADDR: 'GND', NRESET: '3V3' };
  for (const { number, role } of sht31.pins) nets[number] = wiring[role] ?? role;
  const sensor = new Sht31(sht31, { addr: 0x44, pins: { SDA: 0, SCL: 1 } });
  bindSht31(bus, { uid: 'B', ref: 'B', profile: sht31.id, nets }, sensor, () => sht31);
  start();
  const supply = measure().find(row => row.uid === 'B' && row.path.startsWith('VDD'));
  assert.equal(supply?.drop, 3.3);
  for (const value of [0x88, 0xf3, 0x2d]) assert.ok(send(value));
  start();
  assert.ok(send(0x89));
  for (const expected of [0x80, 0x10]) {
    let byte = 0;
    for (let i = 0; i < 8; i++) {
      byte = 2 * byte + Number(drive(true, true) > 2.5);
      drive(true, false);
    }
    assert.equal(byte, expected);
    bit(expected === 0x10); // Controller ACKs the first byte, NACKs the second.
  }
  stop();
  assert.equal(sink.transactions, 0);
  start();
  for (const value of [0x78, 0x40, 0x88]) assert.ok(send(value));
  stop();
  assert.deepEqual(frames, [[0x40, 0x88]]);
});

test('其他地址和读请求不应答，中断地址或数据不补齐，下一次 START 可恢复', t => {
  const { device, start, stop, bit, octet, send } = circuit(t);
  const { frames, sink } = device('A', 0x3c);
  for (const address of [0x7a, 0x79]) {
    start();
    assert.equal(send(address), false);
    assert.equal(send(0x78), false);
  }
  stop();
  start();
  bit(false);
  bit(true);
  stop();
  assert.equal(sink.transactions, 0);
  start();
  assert.ok(send(0x78));
  for (let n = 0; n < 4; n++) bit(n & 1);
  start();
  assert.ok(send(0x78));
  assert.ok(send(0xa5));
  stop();
  start();
  assert.ok(send(0x78));
  octet(0x30); // Only eight pulses. No ninth pulse has been sampled.
  assert.equal(sink.writes, 1);
  assert.deepEqual(frames, [[], [0xa5], []]);
});

test('悬空或无效供电不会生成起始条件和数据', t => {
  for (const settings of [{ pulls: ['D'] }, { pulls: ['C'] }, { vdd: 0 }]) {
    const { device, start, stop, send } = circuit(t, settings);
    const { sink, frames } = device('A', 0x3c);
    start();
    send(0x78);
    send(0x00);
    stop();
    assert.deepEqual(frames, []);
    assert.equal(sink.transactions, 0);
    assert.equal(sink.writes, 0);
  }
});

test('采样数据或 ACK 时出现过渡电压，丢弃这一字节并释放 SDA', t => {
  const { device, drive, start, stop, bit, octet, send } = circuit(t);
  const { frames, sink } = device('A', 0x3c);
  start();
  assert.ok(send(0x78));
  bit(true, [{ a: 'D', b: 'GND', r: 4700, drop: 0 }]); // 1.65 V at SCL rise
  assert.equal(send(0x00), false);
  stop();
  start();
  assert.ok(send(0x78));
  octet(0x55);
  const contention = [{ a: 'D', b: '3V3', r: 30, drop: 0 }];
  const mid = drive(true, false, contention);
  assert.ok(mid > 1.6 && mid < 1.7);
  assert.ok(drive(true, true, contention) > 3.29);
  stop();
  assert.equal(sink.writes, 0);
  assert.deepEqual(frames, [[], []]);
  start();
  assert.ok(send(0x78));
  assert.ok(send(0x80));
  stop();
  assert.deepEqual(frames.at(-1), [0x80]);
});

test('SCL 在过渡区时 SDA 的变化不能算作 START，正常时钟跨越过渡区只采样一次', t => {
  const { device, drive, start, stop, send } = circuit(t);
  const { frames } = device('A', 0x3c);
  const mid = [{ a: 'C', b: 'GND', r: 4700, drop: 0 }];
  drive(true, true);
  drive(false, true, mid);
  drive(false, true);
  drive(false, false);
  assert.equal(send(0x78), false);
  assert.deepEqual(frames, []);
  stop();
  start();
  assert.ok(send(0x78));
  for (const bit of [1, 0, 1, 1, 0, 0, 0, 1]) {
    drive(bit, false);
    drive(bit, true, mid);
    drive(bit, true);
    drive(bit, true, mid);
    drive(bit, false);
  }
  drive(true, false);
  assert.ok(drive(true, true) < 0.1);
  drive(true, false);
  stop();
  assert.deepEqual(frames, [[0xb1]]);
});
