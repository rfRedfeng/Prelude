import { defaults } from './builtins.mjs';
import { bench, validate } from './index.mjs';

function check(ok, message) {
  if (!ok) throw Error(message);
}
function equal(a, b, fields) {
  for (const key of fields) check(a[key] === b[key], key + ' 不一致');
}

// Adapters supply measured schematic coordinates and canonical net IDs. Never
// substitute a default drawing when a placed component is unavailable.
export function plan(def, source, registry = defaults) {
  const { ports } = validate(def, registry);
  const category = registry.get('category', def.category ?? 'sensor');
  const view = def.view ?? category.view;
  const m = def.match;
  check(
    ['uid', 'sheet', 'ref', 'device', 'library', 'symbol'].every(
      (k) => typeof source[k] === 'string' && source[k].trim(),
    ),
    '缺少原图实例或器件引用',
  );
  check(
    Number.isFinite(source.x) &&
      Number.isFinite(source.y) &&
      Number.isFinite(source.rotation) &&
      typeof source.mirror === 'boolean',
    '缺少原图位置或方向',
  );
  if (source.lcsc && m.lcsc) check(source.lcsc === m.lcsc, '料号冲突');
  if (!source.lcsc || !m.lcsc) equal(source, m, ['manufacturer', 'mpn']);
  else for (const key of ['manufacturer', 'mpn']) if (source[key]) equal(source, m, [key]);
  equal(source, m, ['footprint']);
  check(source.pins.length === def.pins.length, '原图脚数不符');
  const pins = def.pins.map((p) => {
    const pin = source.pins.find((x) => x.number === p.number);
    check(
      pin &&
        p.label === pin.label &&
        Number.isFinite(pin.x) &&
        Number.isFinite(pin.y) &&
        typeof pin.net === 'string',
      '原图引脚不符 ' + p.number,
    );
    return { ...pin, role: p.role };
  });
  const nets = [...ports, ...category.ports].map((role) => pins.find((p) => p.role === role).net);
  check(nets.every((n) => n.trim()) && new Set(nets).size === nets.length, '关键端口悬空或短接');
  const { uid, sheet, ref, device, library, symbol, x, y, rotation, mirror } = source;
  return {
    view,
    display: registry.get('view', view).plan(def, source),
    sourceUid: uid,
    sourceSheet: sheet,
    ref,
    device,
    library,
    symbol,
    x,
    y,
    rotation,
    mirror,
    pins,
    model: def.id,
  };
}

export function verifyPlacement(sheet, expected, placed) {
  check(
    typeof placed?.primitiveId === 'string' &&
      placed.primitiveId.trim() &&
      placed.sheet === sheet &&
      sheet !== expected.sourceSheet,
    '未找到独立页上的器件',
  );
  equal(expected, placed, [
    'model',
    'view',
    'sourceUid',
    'sourceSheet',
    'ref',
    'device',
    'library',
    'symbol',
    'x',
    'y',
    'rotation',
    'mirror',
  ]);
  check(Array.isArray(placed.pins) && placed.pins.length === expected.pins.length, '图上引脚数不同');
  for (const p of expected.pins) {
    const actual = placed.pins.find((q) => q.number === p.number);
    check(actual, '图上缺脚 ' + p.number);
    equal(p, actual, ['label', 'x', 'y', 'net']);
  }
}

// One registry per target sheet. Only a verified read-back may create a live
// instance. A selection is routed by primitive ID, not by model name or ref.
export function diagram(sheet, registry = defaults) {
  check(typeof sheet === 'string' && sheet.trim(), '缺少仿真页');
  const instances = new Map();
  const release = new Map();
  return {
    attach(def, source, placed) {
      const expected = plan(def, source, registry);
      verifyPlacement(sheet, expected, placed);
      check(
        !instances.has(placed.primitiveId) &&
          ![...instances.values()].some(
            (x) => x.sourceUid === source.uid && x.sourceSheet === source.sheet,
          ),
        '实例重复',
      );
      const make = def.driver ? registry.get('driver', def.driver) : (config) => bench(config, registry);
      const view = registry.get('view', expected.view);
      check(typeof make === 'function', '驱动未注册 ' + def.driver);
      const config = JSON.parse(JSON.stringify(def));
      const model = make(config, expected);
      check(
        ['set', 'transact', 'reset'].every((k) => typeof model?.[k] === 'function'),
        '驱动接口不完整',
      );
      const id = placed.primitiveId;
      function live() {
        check(instances.get(id) === instance, '图上实例已失效');
      }
      const instance = Object.freeze({
        sourceUid: source.uid,
        sourceSheet: source.sheet,
        ref: expected.ref,
        model: def.id,
        set(name, value) {
          live();
          const input = config.inputs.find((p) => p.name === name);
          check(input && Number.isFinite(value) && value >= input.min && value <= input.max, '输入超范围');
          return model.set(name, value);
        },
        action(event) {
          live();
          return view.action ? view.action(model, event) : { status: 'ignored' };
        },
        reset() {
          live();
          return model.reset();
        },
        transact(event) {
          live();
          return model.transact(event);
        },
      });

      instances.set(placed.primitiveId, instance);
      if (model.dispose) release.set(id, () => model.dispose());
      return instance;
    },
    select(primitiveId) {
      return instances.get(primitiveId);
    },
    clear() {
      const cleanup = [...release.values()];
      instances.clear();
      release.clear();
      const errors = [];
      for (const dispose of cleanup) {
        try {
          dispose();
        } catch (e) {
          errors.push(e);
        }
      }
      if (errors.length) throw new AggregateError(errors, '释放模型失败');
    },
  };
}

// The catalogue is data only. A match never boots firmware or creates a device.
export function identify(catalog, source, registry = defaults) {
  const ids = new Set();
  const candidates = [];
  for (const def of catalog) {
    const { level } = validate(def, registry);
    check(!ids.has(def.id), '目录中重复的模型 ID ' + def.id);
    ids.add(def.id);
    const { lcsc, manufacturer, mpn } = def.match;
    const byPart = lcsc && lcsc === source.lcsc;
    if (!byPart && (manufacturer !== source.manufacturer || mpn !== source.mpn)) continue;
    const result = { id: def.id, by: byPart ? 'lcsc' : 'manufacturer-mpn', level };
    try {
      plan(def, source, registry);
      candidates.push(result);
    } catch (error) {
      candidates.push({ ...result, issue: error.message });
    }
  }
  if (!candidates.length) return { status: 'unknown', candidates };
  if (candidates.length !== 1 || candidates[0].issue) return { status: 'review', candidates };
  return { status: 'identified', candidates };
}
