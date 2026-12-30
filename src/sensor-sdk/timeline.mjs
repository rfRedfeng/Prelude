import { floatingNodes, voltages } from './nodal.mjs';

// Standalone SDK experiment. No firmware backend, EDA access or protocol bytes.
// Supply the roles and canonical net IDs of verified simulation-page pins.
// All times are absolute integer ns. Devices have the same two synchronous
// callbacks regardless of whether they represent an MCU, a sensor or a probe.
const modes = new Set(['high', 'low', 'sink', 'pullup', 'pulldown', 'z']);
const label = (s) => typeof s === 'string' && Boolean(s.trim());

function check(ok, message) {
  if (!ok) throw Error(message);
}

// Offline tests use the same linear nodal solver as the plugin. User code
// can supply passive branches or an external transient adapter. Voltages
// and signed pad currents are sampled together after all devices stamp.
export function solvePins({ drives, branches = [], vdd = 3.3 }) {
  check(Number.isFinite(vdd) && vdd > 0, '供电无效');
  const fixed = new Map([['3V3', vdd], ['GND', 0]]);
  const nodes = new Set(drives.map(d => d.net));
  const parts = branches.map(({ a, b, r, drop = 0 }) => {
    check(label(a) && label(b), '支路端点无效');
    nodes.add(a);
    nodes.add(b);
    return { a, b, r, drop };
  });
  const ports = drives.map(({ net, mode }) => {
    if (mode === 'z') return null;
    const b = mode === 'high' || mode === 'pullup' ? '3V3' : 'GND';
    const r = mode === 'pullup' || mode === 'pulldown' ? 45000 : 30;
    const part = { a: net, b, r, drop: 0 };
    parts.push(part);
    return part;
  });
  const volts = voltages(fixed, nodes, parts);
  for (const net of floatingNodes(fixed, nodes, parts)) volts.set(net, null);
  const milliamps = ports.map(p => p ? (fixed.get(p.b) - volts.get(p.a)) * 1000 / p.r : 0);
  return { volts, milliamps };
}

function prepare(devices, ns) {
  const drives = [];
  for (const { id, pins, driver } of devices) {
    const outputs = driver.prepare(ns);
    check(outputs && [Object.prototype, null].includes(Object.getPrototypeOf(outputs)), id + ' 需要同步返回引脚驱动');
    for (const role of Object.keys(outputs)) check(pins.has(role), id + ' 未接入端口 ' + role);
    for (const [role, net] of pins) {
      const mode = Object.hasOwn(outputs, role) ? outputs[role] : 'z';
      check(modes.has(mode), id + '.' + role + ' 驱动无效');
      drives.push(Object.freeze({ id, role, net, mode }));
    }
  }
  return Object.freeze(drives);
}

// A callback may keep a previously scheduled future event by returning
// undefined, cancel it with null, or replace it with a strictly later time.
function deadline(ns, prior, next) {
  if (next === undefined && prior > ns) return prior;
  if (next == null) return Infinity;
  check(Number.isSafeInteger(next) && next > ns, '下次事件必须晚于本次仿真时刻');
  return next;
}

export function timeline({ solve = solvePins, branches = [], vdd = 3.3 } = {}) {
  check(typeof solve === 'function', '缺少节点求解器');
  const devices = [];
  let now = 0, next = 0, solverDue = Infinity, volts = new Map();
  let started = false, busy = false, failed = false;

  function tick(ns) {
    const drives = prepare(devices, ns);
    const result = solve({ ns, drives, branches, vdd });
    check(result?.volts instanceof Map, '求解器需同步返回节点电压表');
    const snapshot = new Map(result.volts);
    for (const { net } of drives) {
      const v = snapshot.get(net);
      check(v === null || Number.isFinite(v), '节点电压缺失或无效 ' + net);
    }
    solverDue = deadline(ns, solverDue, result.nextNs);
    if (result.milliamps !== undefined)
      check(result.milliamps.length === drives.length && result.milliamps.every(Number.isFinite), '求解器的端口电流无效');
    let port = 0;
    next = solverDue;
    for (const device of devices) {
      const local = Object.fromEntries([...device.pins].map(([role, net]) => [role, snapshot.get(net)]));
      const currents = Object.fromEntries([...device.pins.keys()].map(role => [role, result.milliamps?.[port++] ?? null]));
      const due = device.driver.commit(ns, Object.freeze(local), Object.freeze(currents));
      device.due = deadline(ns, device.due, due);
      next = Math.min(next, device.due);
    }
    volts = snapshot;
  }

  return {
    attach(id, pins, driver) {
      check(!started, '接线变化后请新建时间线');
      check(label(id) && !devices.some((d) => d.id === id), '图页实例为空或重复');
      check(Array.isArray(pins) && pins.length, '缺少引脚');
      const wiring = new Map();
      for (const pin of pins) {
        check(label(pin?.role) && !wiring.has(pin.role) && label(pin.net), id + ' 引脚或网络无效');
        wiring.set(pin.role, pin.net);
      }
      check(typeof driver?.prepare === 'function' && typeof driver.commit === 'function', '驱动需实现 prepare 和 commit');
      devices.push({ id, pins: wiring, driver, due: Infinity });
    },
    runUntil(ns) {
      check(!failed && !busy && devices.length, '时间线已中止、重入或没有器件');
      check(Number.isSafeInteger(ns) && ns >= now, '目标仿真时刻无效或倒退');
      if (!started) devices.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      started = busy = true;
      let events = 0;
      try {
        // The caller's slice boundary must never create a synthetic edge.
        while (next <= ns) {
          tick(next);
          events++;
        }
        now = ns;
        return { ns, events, volts: new Map(volts) };
      } catch (error) {
        // A throwing commit may already have advanced a driver. Never replay it.
        failed = true;
        throw error;
      } finally {
        busy = false;
      }
    },
  };
}
