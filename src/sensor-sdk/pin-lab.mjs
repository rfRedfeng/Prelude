import { verifyPlacement } from './diagram.mjs';
import { timeline } from './timeline.mjs';

// Offline SDK host. A transaction factory is never silently used as a pin
// driver. Every attached instance, including two copies of the same chip,
// gets its own factory call, image copy, and lifetime.
export function pinLab(kit, sheet, options) {
  if (typeof sheet !== 'string' || !sheet.trim()) throw Error('缺少仿真页');
  const devices = new Map();
  let clock, live = new Map(), busy = false;
  function editable() {
    if (clock || busy) throw Error('停止后才能修改或启动');
  }
  function release() {
    const instances = [...live.values()].reverse();
    live.clear();
    clock = undefined;
    const errors = [];
    for (const endpoint of instances) {
      try { endpoint?.dispose?.(); }
      catch (error) { errors.push(error); }
    }
    return errors;
  }
  function run(operation) {
    if (busy) throw Error('禁止重入');
    busy = true;
    try { return operation(); }
    catch (error) {
      const errors = release();
      if (errors.length) throw new AggregateError([error, ...errors], '运行与清理均失败');
      throw error;
    } finally { busy = false; }
  }
  return {
    bind(source, placed) {
      editable();
      const plan = kit.plan(source);
      verifyPlacement(sheet, plan, placed);
      const id = placed.primitiveId;
      if (devices.has(id) || [...devices.values()].some(d =>
        d.plan.sourceUid === plan.sourceUid && d.plan.sourceSheet === plan.sourceSheet))
        throw Error('实例重复 ' + id);
      const def = kit.registry.get('device', plan.model);
      if (!def.driver) throw Error(plan.ref + ' 仅有事务规则，缺少引脚驱动');
      const create = kit.registry.get('endpoint', def.driver);
      devices.set(id, { plan, create, mcu: def.category === 'mcu' });
      return id;
    },
    bindFirmware(id, bytes) {
      editable();
      const device = devices.get(id);
      if (!device?.mcu || !(bytes instanceof Uint8Array) || !bytes.length)
        throw Error('需要已绑定的主控实例和非空镜像');
      device.image = new Uint8Array(bytes);
    },
    start() {
      editable();
      if (!devices.size) throw Error('缺少已核验的器件');
      for (const { mcu, image, plan } of devices.values())
        if (mcu && !image) throw Error(plan.ref + ' 尚未绑定固件');
      run(() => {
        clock = timeline(options);
        for (const [id, { plan, create, image }] of devices) {
          const definition = kit.registry.get('device', plan.model);
          const endpoint = create({ id, definition, image: image?.slice() });
          live.set(id, endpoint);
          clock.attach(id, plan.pins, endpoint);
        }
      });
    },
    runUntil(ns) {
      if (!clock) throw Error('请先启动');
      return run(() => clock.runUntil(ns));
    },
    stop() {
      run(() => {
        const errors = release();
        if (errors.length) throw new AggregateError(errors, '释放引脚端点失败');
      });
    },
  };
}
