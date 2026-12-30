import { capabilities, diagnostic, validate } from '../../cli/index.mjs';
import { isAssetId } from '../../core/registry/resources.ts';
import { verify } from '../../verification/index.mjs';
import { createDebugger, debugCatalog } from './debug.mjs';
import { compare } from './retest.mjs';

const experiment = {
  circuit: { type: 'object', description: 'CircuitIR v1 电路对象' },
  assets: { type: 'object', description: 'v1 固件绑定与资源 ID、SHA-256 清单' },
};
const id = { type: 'string', minLength: 1, description: '本进程 cosim_verify 返回的 runId' };
function tool(name, description, properties, required = Object.keys(properties)) {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } };
}

export const catalog = [
  tool('cosim_capabilities', '查询本机可用的器件模型和引擎。', {}),
  tool('cosim_validate', '预检电路与固件、引擎资源。预检通过只表示可以启动。', experiment),
  tool('cosim_verify', '按输入用例仿真。检查 status、firstDifference 与 stopped。复测传 previousRunId 锁定用例和模型。', {
    ...experiment, case: { type: 'object', description: '新用例用 version: 2，含 name、steps，只按所列判据验收，policy 可省略或为 explicit。旧 v1 可写 policy 为 explicit，省略时保留旧温控保护规则。每步有 us、可选 inputs 与 checks。按 kind 和 uid 选 pin（io，field 为 volts 或 ma，正值流出）、branch（多支路指定 path，field 为 drop、ma 或 mw），用 equals 或 min 和可选 max。也可选 port、current（旧 LED）、reads、interrupts、register（name）、memory（address 与 bytes）、uart（equals）。display 用 equals 核对 field，pixel 给零基 x、y 和布尔值，line 给零基 row 和含空格的完整行，on 或 backlight 给布尔值。' },
    previousRunId: id,
  }, ['circuit', 'assets', 'case']),
  ...debugCatalog(tool, experiment),
  tool('cosim_report', '按运行 ID 读取完整报告，含逐步判据和原始观测。', { runId: id }),
];

function requireInput(ok, message, code = 'invalid_input') {
  if (!ok) throw Object.assign(new Error(message), { code });
}
const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
const limit = (ok, message) => requireInput(ok, message, 'limit');

function bounded(value, depth = 0) {
  limit(depth <= 16, '对象嵌套超过 16 层');
  if (typeof value === 'number') requireInput(Number.isFinite(value), '数字越界');
  if (typeof value === 'string') limit(value.length <= 1024, '字段值过长');
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      limit(key.length <= 128, '字段名过长');
      bounded(child, depth + 1);
    }
  }
}

function check(name, args) {
  const { properties, required } = catalog.find(t => t.name === name).inputSchema;
  requireInput(object(args), 'arguments 应为对象');
  requireInput(required.every(k => Object.hasOwn(args, k)), '缺少工具参数');
  for (const [k, v] of Object.entries(args)) {
    requireInput(Object.hasOwn(properties, k), '未知工具参数');
    const spec = properties[k];
    if (spec.type === 'integer')
      requireInput(Number.isSafeInteger(v) && v >= spec.minimum && v <= spec.maximum, '无效整数参数 ' + k);
    else requireInput(spec.type === 'object' ? object(v) : typeof v === 'string' && v, '无效参数 ' + k);
  }
  bounded(args);
  if (args.circuit) {
    const { parts } = args.circuit, { firmware, resources } = args.assets;
    requireInput(Array.isArray(parts) && Array.isArray(firmware) && Array.isArray(resources), '缺少元件或资源清单');
    limit(parts.length <= 128 && firmware.length <= 4 && resources.length <= 64, '元件、主控或资源数量超过限制');
    for (const row of firmware) requireInput(isAssetId(row?.asset), '无效固件标识');
    for (const row of resources) requireInput(isAssetId(row?.id), '无效资源标识');
  }
  if (args.case) {
    requireInput(Array.isArray(args.case.steps), '缺少用例步骤');
    limit(args.case.steps.length <= 64, '最多 64 步');
    let time = 0;
    for (const step of args.case.steps) {
      requireInput(Number.isSafeInteger(step?.us) && step.us > 0, '步长应为正整数微秒');
      time += step.us;
      limit(time <= 5_000_000, '总仿真时间不超过 5 秒');
      limit(!(step.inputs?.length > 64 || step.checks?.length > 64), '每步最多 64 个输入和 64 条检查');
    }
  }
}

function result(value, isError = false) {
  return { isError, structuredContent: value, content: [{ type: 'text', text: JSON.stringify(value) }] };
}

// Each stdio connection owns its history. No filenames, output paths or resource
// roots are taken from a tool argument. No operation writes to an input object.
export function createTools({ root } = {}) {
  const debug = createDebugger(root);
  const history = new Map();
  function read(runId) {
    requireInput(history.has(runId), '本进程没有这次运行或报告已过期', 'unknown_run');
    return history.get(runId);
  }
  async function call(name, args) {
    try {
      check(name, args);
      if (name.startsWith('cosim_debug_')) return result(await debug.call(name, args));
      if (name === 'cosim_capabilities') return result(capabilities());
      if (name === 'cosim_report') return result(read(args.runId).report);
      if (name === 'cosim_validate') return result(await validate(args, { root }));
      const { previousRunId, ...data } = args;
      const comparison = previousRunId ? compare(read(previousRunId), data) : undefined;
      const deadline = performance.now() + 15_000;
      // The same per-step event budget as the CLI is essential for long HAL
      // windows. The MCP host only adds a cooperative wall-clock deadline.
      const budget = { cancelled: () => performance.now() >= deadline };
      const report = await verify(data, { root, budget, origin: 'mcp' });
      if (comparison) report.comparison = comparison;
      limit(Buffer.byteLength(JSON.stringify(report)) <= 4 * 1024 * 1024, '报告超过 4 MiB，请缩短用例');
      history.set(report.runId, { report, data });
      if (history.size > 16) history.delete(history.keys().next().value);
      const { evidence, ...summary } = report;
      return result(summary);
    } catch (error) {
      return result({ error: diagnostic(error) }, true);
    }
  }
  return Object.assign(call, { close: debug.close });
}
