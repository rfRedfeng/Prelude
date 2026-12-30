import { byte, check, definitionFor, schemaFor } from './spec.mjs';
import { defaults } from './builtins.mjs';
export { rtu, standardRegistry } from './builtins.mjs';
export { createRegistry } from './bank.mjs';
export { schemaFor } from './spec.mjs';
export const schema = schemaFor(defaults);

function requireThat(ok, message) {
  if (!ok) throw Error(message);
}
function unique(items, key) {
  requireThat(new Set(items.map((x) => x[key])).size === items.length, '重复字段 ' + key);
}
function encode(field, value) {
  if (typeof field === 'number') return [field];
  const { format, scale, offset } = field;
  const n = Math.round(value * scale + offset);
  const limit = format.endsWith('8') ? 256 : 65536;
  const low = format.startsWith('i') ? -limit / 2 : 0;
  requireThat(Number.isSafeInteger(n) && n >= low && n < low + limit, field.input + ' 编码溢出');
  if (limit === 256) return [n & 255];
  const pair = [(n >>> 8) & 255, n & 255];
  return format.endsWith('le') ? pair.reverse() : pair;
}
const selector = (state, request) => JSON.stringify([state, request]);
export function validate(def, registry = defaults) {
  check(def, definitionFor(registry));
  unique(def.pins, 'role');
  unique(def.pins, 'number');
  unique(def.inputs, 'name');
  const protocol = registry.get('protocol', def.bus.kind);
  const category = registry.get('category', def.category ?? 'sensor');
  registry.get('view', def.view ?? category.view);
  category.validate?.(def);
  const ports = typeof protocol.ports === 'function' ? protocol.ports(def.bus) : protocol.ports;
  const required = [...ports, ...category.ports];
  requireThat(new Set(required).size === required.length, '重复信号或与电源重名');
  for (const role of required) {
    requireThat(
      def.pins.some((pin) => pin.role === role),
      '缺少端口 ' + role,
    );
  }
  for (const input of def.inputs) {
    requireThat(input.min <= input.initial && input.initial <= input.max, input.name + ' 默认值超范围');
  }
  requireThat(Boolean(def.driver) !== Boolean(def.rules), 'driver 和 rules 须且只能选择一个');
  if (def.driver)
    return {
      id: def.id,
      kind: def.bus.kind,
      ports: [...ports],
      level: 'requires-driver',
      driver: def.driver,
    };
  const keys = new Set();
  for (const r of def.rules) {
    const key = selector(r.state ?? 'idle', r.request);
    requireThat(!keys.has(key), '重复请求规则');
    keys.add(key);
    let size = 0;
    for (const field of r.reply) {
      if (typeof field === 'number') {
        size++;
        continue;
      }
      const input = def.inputs.find((p) => p.name === field.input);
      requireThat(input, '未声明输入 ' + field.input);
      encode(field, input.min);
      size += encode(field, input.max).length;
    }
    requireThat(size <= 256, '响应过长');
    protocol.checkRule?.(r, size);
  }
  const reachable = new Set(['idle']);
  for (const state of reachable)
    for (const r of def.rules) {
      if ((r.state ?? 'idle') === state) reachable.add(r.next ?? state);
    }
  for (const r of def.rules) requireThat(reachable.has(r.state ?? 'idle'), '存在不可达状态');
  return { id: def.id, kind: def.bus.kind, ports: [...ports], level: 'transaction' };
}

// Test bench and diagram runtime use the same transaction model. No executable
// content, file names or external resources are loaded from a definition.
export function bench(definition, registry = defaults) {
  validate(definition, registry);
  const protocol = registry.get('protocol', definition.bus.kind);
  requireThat(!definition.driver, '需要宿主提供已审核驱动 ' + definition.driver);
  const def = JSON.parse(JSON.stringify(definition));
  const rules = new Map(def.rules.map((r) => [selector(r.state ?? 'idle', r.request), r]));
  const inputs = new Map(def.inputs.map((i) => [i.name, i.initial]));
  let state = 'idle';
  return {
    set(name, value) {
      const input = def.inputs.find((i) => i.name === name);
      requireThat(
        input && Number.isFinite(value) && value >= input.min && value <= input.max,
        '输入无效 ' + name,
      );
      inputs.set(name, value);
    },
    reset() {
      state = 'idle';
    },
    transact(event) {
      requireThat(Array.isArray(event.request) && event.request.length <= 256, '无效请求长度');
      for (const b of event.request) check(b, byte);
      const request = protocol.decode(def.bus, event);
      if (!request) return { status: 'ignored' };
      const rule = rules.get(selector(state, request));
      if (!rule) return { status: 'unsupported' };
      const data = rule.reply.flatMap((f) => encode(f, inputs.get(f.input)));
      state = rule.next ?? state;
      const reply = protocol.encode ? protocol.encode(def.bus, data) : data;
      return { status: 'matched', reply };
    },
  };
}
