import assert from 'node:assert/strict';
import test from 'node:test';
import { Peripherals } from '../../core/runtime/peripherals.ts';
import { Network } from '../../core/solver/network.ts';

const r = { uid: 'R1', ref: 'R1', nets: ['', '3V3', 'DATA'], ohms: 10000 };
const board = {
  parts: [r, { uid: 'J1', nets: ['', 'FREE', '\0J1.2'] }], omitted: [{ uid: 'open1' }],
  sensors: [], switches: [], leds: [], resistors: [r],
};
const pad = (low = false) => ({ low, high: false, pullUp: false, pullDown: false });
const peer = (uid, terminal = 77, net = 'DATA') => ({
  uid, ref: uid, nets: new Map([[terminal, net]]),
  port: { pad: () => pad(), receive: () => false },
});

test('外设通过各自端子看同一次求解，驱动变化后同刻重算，悬空电位不伪造为零', () => {
  const bus = new Peripherals();
  const network = new Network(board, { vdd: 3.3, resistance: new Map() }, 8);
  const sink = peer('sink');
  const probe = peer('probe', 110);
  let low = false;
  const observed = [];
  sink.port.pad = () => pad(low);
  sink.port.receive = levels => {
    assert.deepEqual([...levels.keys()], [77]);
    if (low) return false;
    low = true;
    return true;
  };
  probe.port.receive = (levels, volts, vdd, now) => {
    assert.deepEqual([...levels.keys()], [110]);
    observed.push([now, levels.get(110), vdd, volts.get(110)]);
  };
  bus.attach(board, sink);
  bus.attach(board, probe);
  bus.attach(board, peer('free', 11, 'FREE'));
  probe.nets.set(110, 'FREE'); // Assembly owns a copy of the wiring.
  function solve() {
    const drivers = [];
    bus.stamp(drivers);
    network.drive(drivers, new Set(), 500);
    return bus.observe(500, network);
  }
  assert.equal(solve(), true);
  assert.equal(solve(), false);
  assert.deepEqual(observed.map(x => x.slice(0, 3)), [[500, true, 3.3], [500, false, 3.3]]);
  assert.ok(observed[0][3] > 3.29 && observed[1][3] < 0.01);
  const rows = bus.measurements(network, new Set(['sink', 'free']));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].path, '77 → VSS');
  assert.ok(Math.abs(rows[0].ma - 3300 / 10030) < 1e-6);
  assert.equal(rows[1].drop, null);
  assert.equal(rows[1].ma, null);
  bus.stop();
});

test('外接设备不能复用在板或已省略的 UID，不能连接悬空占位和缺失的网络', () => {
  const bus = new Peripherals();
  for (const uid of ['R1', 'open1', '']) assert.throws(() => bus.attach(board, peer(uid)), /标识/);
  for (const [pin, net] of [[0, 'absent'], [12, '\0J1.2'], [-1, 'DATA'], [0.5, 'DATA']]) {
    assert.throws(() => bus.attach(board, peer('peer', pin, net)), /连接无效/);
  }
  bus.attach(board, peer('peer'));
  assert.throws(() => bus.attach(board, peer('peer')), /重复接入/);
});

test('装配器按最早截止时间推进，分开处理排队、驱动和最终采样', () => {
  const bus = new Peripherals();
  const events = [];
  const pinDevice = peer('peer');
  pinDevice.next = 17;
  bus.attach(board, pinDevice);
  const endpoint = {
    next: 15, queued: true,
    advance: us => events.push(['us', us]),
    stamp: () => events.push(['drive']),
    observe: tick => { events.push(['sense', tick]); return true; },
    sample: tick => events.push(['capture', tick]),
  };
  bus.install('endpoint', endpoint);
  assert.equal(bus.next, 15);
  assert.equal(bus.queued, true);
  endpoint.next = 22;
  endpoint.queued = false;
  assert.equal(bus.next, 17);
  assert.equal(bus.queued, false);
  bus.advance(1.875);
  bus.stamp([]);
  const net = { digital: () => true, voltage: () => 3.3, v: new Map([['3V3', 3.3]]) };
  assert.equal(bus.observe(15, net), true);
  bus.sample(15, net);
  assert.deepEqual(events, [['us', 1.875], ['drive'], ['sense', 15], ['capture', 15]]);
  pinDevice.next = NaN;
  assert.throws(() => bus.next, /peer/);
});

test('部分组件停止失败仍释放其他组件，重复停止不会重复调用', () => {
  const bus = new Peripherals();
  const released = [];
  bus.install('broken', { stop() { released.push('broken'); throw Error('broken'); } });
  bus.attach(board, { ...peer('peer'), stop() { released.push(this.uid); } });
  assert.throws(() => bus.stop(), error => error instanceof AggregateError && error.errors[0].message === 'broken');
  bus.stop();
  assert.deepEqual(released, ['broken', 'peer']);
  assert.equal(bus.next, Infinity);
  assert.throws(() => bus.attach(board, peer('again')), /停止/);
});
