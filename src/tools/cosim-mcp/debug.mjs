import { randomUUID } from 'node:crypto';
import { createHost } from '../../cli/assembly.mjs';
import { experiment, fail } from '../../cli/input.mjs';

const session = { sessionId: { type: 'string', description: '本连接 cosim_debug_start 返回的 sessionId' } };
const controller = { ...session, uid: { type: 'string', description: '主控实例 UID，如 U1' } };
const core = { type: 'integer', minimum: 0, maximum: 255, description: '核编号，默认 0' };
const address = { type: 'integer', minimum: 0, maximum: 0xffffffff, description: '无符号字节地址，用十进制整数' };
const maxSteps = 10_000;

export function debugCatalog(tool, inputs) {
  return [
    tool('cosim_debug_start', '校验资源，在复位入口创建独立暂停会话。返回每颗主控实际加载的调试能力，debug 为 null 时仍可按时间推进。', inputs),
    tool('cosim_debug_inspect', '读取当前核、引脚与电路，可选读取内部 RAM。不会推进时间或发起外设读。', {
      ...controller, core, address, length: { type: 'integer', minimum: 1, maximum: 256, description: '读内存字节数，默认 16' },
    }, Object.keys(controller)),
    tool('cosim_debug_step', '推进至下一指令或外设边界。所有核和电路共享时间，executed 为所选核实际执行数。', {
      ...controller, core,
    }, Object.keys(controller)),
    tool('cosim_debug_run_to', '在选定核下一次 PC 命中时停止，预算耗尽返回 reached=false，默认 1000 步。', {
      ...controller, core, address, maxSteps: { type: 'integer', minimum: 1, maximum: maxSteps },
    }, [...Object.keys(controller), 'address']),
    tool('cosim_debug_advance', '推进整图至绝对仿真时间，最多前进 250000 µs，适合跨过启动或休眠。', {
      ...session, timeUs: { type: 'integer', minimum: 1, maximum: 5_000_000 },
    }),
    tool('cosim_debug_input', '在当前时刻设置一个已建模的器件或主控输入，下次推进生效。', {
      ...session, input: { type: 'object', required: ['uid', 'name', 'value'], additionalProperties: false,
        properties: { uid: { type: 'string' }, name: { type: 'string' }, value: { type: ['boolean', 'number', 'string'] } } },
    }),
    tool('cosim_debug_stop', '释放本连接的调试会话及所有内核。', session),
  ];
}

// The transport serializes requests. One paused circuit per stdio connection;
// no shared engine singleton, paths from callers or writes to guest memory.
export function createDebugger(root) {
  let live;
  function close() {
    const prior = live;
    live = undefined;
    prior?.runtime.stop();
  }

  async function call(name, args) {
    if (name === 'cosim_debug_start') {
      if (live) fail('debug_active', 'sessionId', '请先结束当前调试');
      const runtime = await createHost(args).app.createSession(experiment(args, root));
      try {
        const controllers = runtime.debugInfo();
        live = { runtime, controllers, sessionId: randomUUID() };
        return { sessionId: live.sessionId, timeUs: 0, controllers };
      } catch (error) {
        runtime.stop();
        throw error;
      }
    }

    const { sessionId, uid, core = 0, address, length, input, timeUs } = args;
    if (!live || live.sessionId !== sessionId) fail('unknown_session', 'sessionId', '调试会话不存在或已结束');
    const { runtime, controllers } = live;
    const deadline = performance.now() + 15_000;
    const budget = { cancelled: () => performance.now() >= deadline };
    try {
      if (name === 'cosim_debug_stop') {
        close();
        return { sessionId, stopped: runtime.stopped };
      }
      if (name === 'cosim_debug_input') {
        if (Object.keys(input).length !== 3 || !['uid', 'name', 'value'].every(k => Object.hasOwn(input, k))
          || typeof input.uid !== 'string' || typeof input.name !== 'string'
          || !['string', 'boolean', 'number'].includes(typeof input.value))
          fail('invalid_input', 'input', '需要 uid、name 与标量 value');
        runtime.setInput(input);
        return { sessionId, applied: true, timeUs: runtime.observe().timeUs };
      }
      if (name === 'cosim_debug_advance') {
        const now = runtime.observe().timeUs;
        if (timeUs <= now || timeUs - now > 250_000)
          fail('invalid_input', 'timeUs', '目标须在当前时刻之后且不超过 250000 µs');
        return { sessionId, timeUs: runtime.advanceTo(timeUs, budget) };
      }
      const cpu = controllers.find(c => c.uid === uid);
      if (!cpu) fail('invalid_input', 'uid', '未知主控');
      const reading = name === 'cosim_debug_inspect';
      if (!cpu.debug && (!reading || core || address !== undefined))
        fail('unsupported_debug', 'uid', '已加载的引擎未提供指令调试');
      if (cpu.debug && core >= cpu.debug.coreCount) fail('invalid_input', 'core', '无效的核编号');
      if (length !== undefined && address === undefined) fail('invalid_input', 'address', '请指定内存起始地址');
      let progress;
      if (name === 'cosim_debug_step') progress = runtime.stepInstruction(uid, core);
      if (name === 'cosim_debug_run_to') {
        if (!cpu.debug.runToPC) fail('unsupported_debug', 'uid', '不支持运行至地址');
        if (address % cpu.debug.pcAlignment) fail('invalid_input', 'address', '指令地址未对齐');
        progress = runtime.runToPC(uid, address, args.maxSteps ?? 1000, core, budget);
      }
      const memory = reading && address !== undefined ? { address, length: length ?? 16 } : undefined;
      const debug = cpu.debug ? runtime.inspect(uid, core, memory) : null;
      const sample = runtime.observe();
      const { ports, interrupts, uart, uartDropped } = sample.controllers[uid];
      return { sessionId, uid, timeUs: sample.timeUs, progress, debug, ports, interrupts, uart, uartDropped,
        currentsMA: sample.currentsMA, devices: sample.devices, warnings: sample.warnings };
    } finally {
      if (runtime.stopped) live = undefined;
    }
  }
  return { call, close };
}
