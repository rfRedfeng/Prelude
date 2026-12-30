import { test } from 'node:test';
import assert from 'node:assert/strict';
import { solvePins, timeline } from './timeline.mjs';

const pin = (role, net) => ({ role, net });

// Two synthetic endpoints: the transmitter sends pulse widths, the receiver
// observes voltages and answers via a separate pin. Only the test reads both
// traces. Neither endpoint receives the other one's instructions or bits.
function experiment({ reverse = false, data = 'wire', split = false } = {}) {
  const clock = timeline();
  const acks = [], bits = [];
  const edges = [1000, 2000, 3000, 6000];
  const tx = {
    prepare(ns) {
      return { OUT: edges.filter((edge) => edge <= ns).length % 2 ? 'high' : 'low' };
    },
    commit(ns, { ACK }) {
      if (ACK > 2) acks.push(ns);
      return edges.find((edge) => edge > ns);
    },
  };
  let rise, replyAt;
  const rx = {
    prepare(ns) {
      return { REPLY: ns === replyAt ? 'high' : 'low' };
    },
    commit(ns, { DATA }) {
      if (ns === replyAt) return ns + 200;
      if (DATA > 2 && rise === undefined) rise = ns;
      if (DATA === 0 && rise !== undefined) {
        bits.push(ns - rise > 2000 ? 1 : 0);
        rise = undefined;
        replyAt = ns + 100;
        return replyAt;
      }
    },
  };
  const parts = [
    ['cpu-b', [pin('DATA', data), pin('REPLY', 'return')], rx],
    ['cpu-a', [pin('OUT', 'wire'), pin('ACK', 'return')], tx],
  ];
  for (const part of reverse ? parts.reverse() : parts) clock.attach(...part);
  if (split) {
    clock.runUntil(1100);
    assert.equal(clock.runUntil(1700).events, 0);
    clock.runUntil(4000);
  }
  clock.runUntil(7000);
  return { bits, acks };
}

test('两个虚拟端点按脉宽解码和回送，乱序挂载或分片推进不改变结果，断线无应答', () => {
  const expected = { bits: [0, 1], acks: [2100, 6100] };
  assert.deepEqual(experiment(), expected);
  assert.deepEqual(experiment({ reverse: true, split: true }), expected);
  assert.deepEqual(experiment({ data: 'miswired' }), { bits: [], acks: [] });
});

test('每时刻所有端点先驱动，统一求解后只回读各自端口，开漏同时拉低与释放遵循上拉', () => {
  const phases = [], seen = [];
  const clock = timeline({
    solve(event) {
      phases.push('solve');
      assert.equal(event.drives.length, 4);
      return solvePins(event);
    },
  });
  for (const [id, release] of [['A', 10], ['B', 20]]) {
    clock.attach(id, [pin('IO', 'bus')], {
      prepare(ns) {
        phases.push('drive ' + id);
        return { IO: ns < release ? 'sink' : 'z' };
      },
      commit(ns, local) {
        phases.push('sample ' + id);
        assert.deepEqual(Object.keys(local), ['IO']);
        assert.ok(Object.isFrozen(local));
        if (!ns) return release;
      },
    });
  }
  clock.attach('sensor', [pin('P', 'bus'), pin('IN', 'floating')], {
    prepare() {
      phases.push('drive sensor');
      return { P: 'pullup' };
    },
    commit(ns, local) {
      phases.push('sample sensor');
      seen.push([ns, local.P, local.IN]);
    },
  });
  assert.equal(clock.runUntil(40).events, 3);
  assert.deepEqual(seen.map(([ns, v, z]) => [ns, Number(v.toFixed(5)), z]), [[0, 0.0011, null], [10, 0.0022, null], [20, 3.3, null]]);
  const order = ['drive A', 'drive B', 'drive sensor', 'solve', 'sample A', 'sample B', 'sample sensor'];
  assert.deepEqual(phases, [...order, ...order, ...order]);
});

test('反向推挽输出按两个 30 Ω 端口分压，两端符号相反', () => {
  const seen = [];
  const clock = timeline();
  for (const id of ['A', 'B']) {
    clock.attach(id, [pin('P', 'NET')], {
      prepare: ns => ({ P: id === 'B' && ns === 5 ? 'low' : 'high' }),
      commit(ns, { P: v }, { P: ma }) {
        if (ns === 5) seen.push([id, v, ma]);
        else return 5;
      },
    });
  }
  clock.runUntil(10);
  assert.equal(seen.length, 2);
  for (const [id, v, ma] of seen) {
    assert.ok(Math.abs(v - 1.65) < 1e-6);
    assert.ok(Math.abs(ma - (id === 'A' ? 55 : -55)) < 1e-6);
  }
});

test('端口电流随外接负载而变，断线节点悬空', () => {
  for (const r of [100, 10000]) {
    const branch = [{ a: 'tx', b: 'rx', r: 1000 }, { a: 'rx', b: 'GND', r }];
    const clock = timeline({ branches: branch });
    clock.attach('U1', [pin('OUT', 'tx'), pin('NC', 'open')], {
      prepare: () => ({ OUT: 'high' }),
      commit(ns, local, current) {
        assert.equal(local.NC, null);
        assert.equal(current.NC, 0);
        assert.ok(Math.abs(current.OUT - 3300 / (1030 + r)) < 1e-6);
      },
    });
    const { volts } = clock.runUntil(100);
    assert.ok(Math.abs(volts.get('rx') - 3.3 * r / (1030 + r)) < 1e-6);
  }
});

test('注入求解器可插入采样时刻，端点读取求解电压而非驱动意图', () => {
  const seen = [];
  const clock = timeline({
    solve: ({ ns }) => ({ volts: new Map([['net', ns ? 2.71 : 0.15]]), nextNs: ns ? undefined : 80 }),
  });
  clock.attach('part', [pin('IO', 'net')], {
    prepare: () => ({ IO: 'high' }),
    commit(ns, local) { seen.push([ns, local.IO]); },
  });
  const first = clock.runUntil(10);
  first.volts.set('net', 9);
  assert.equal(clock.runUntil(60).volts.get('net'), 0.15);
  clock.runUntil(80);
  assert.deepEqual(seen, [[0, 0.15], [80, 2.71]]);
  assert.throws(() => clock.runUntil(79), /倒退/);
  assert.throws(() => clock.attach('new', [], {}), /新建/);
});

test('拒绝重复实例、未知端口、空网络、过期事件和不完整求解', () => {
  const driver = { prepare: () => ({}), commit: () => 0 };
  const pins = [pin('A', 'net')];
  const clock = timeline();
  clock.attach('part', pins, driver);
  assert.throws(() => clock.attach('part', pins, driver), /重复/);
  assert.throws(() => clock.attach('other', [pin('B', '')], driver), /网络/);
  assert.throws(() => clock.runUntil(1), /晚于/);
  const badPin = timeline();
  badPin.attach('part', pins, { ...driver, prepare: () => ({ B: 'low' }) });
  assert.throws(() => badPin.runUntil(0), /未接入/);
  const badSolve = timeline({ solve: () => ({ volts: new Map() }) });
  badSolve.attach('part', pins, driver);
  assert.throws(() => badSolve.runUntil(0), /节点电压/);
});
