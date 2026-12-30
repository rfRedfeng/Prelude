// The JSON Schema and the runtime share this small, closed set of field types.
const text = { type: 'string', minLength: 1, maxLength: 120 };
const number = { type: 'number' };
const name = { ...text, pattern: '^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$' };
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const constant = (...values) => ({ enum: values });
const list = (items, maxItems, minItems = 0) => ({ type: 'array', items, minItems, maxItems });
const object = (properties, optional = []) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required: Object.keys(properties).filter((key) => !optional.includes(key)),
});
export const byte = integer(0, 255);
const value = {
  oneOf: [
    byte,
    object({
      input: name,
      format: constant('u8', 'i8', 'u16be', 'i16be', 'u16le', 'i16le'),
      scale: number,
      offset: number,
    }),
  ],
};
export function definitionFor(registry) {
  const bus = {
    oneOf: registry.entries('protocol').map(([kind, p]) => object({ kind: constant(kind), ...p.fields })),
  };
  return object(
    {
      $schema: text,
      version: constant(1),
      id: name,
      category: constant(...registry.list('category')),
      view: constant(...registry.list('view')),
      match: object(
        { lcsc: { ...text, pattern: '^C[0-9]+$' }, manufacturer: text, mpn: text, footprint: text },
        ['lcsc'],
      ),
      pins: list(object({ role: name, number: text, label: text }), 256, 1),
      bus,
      inputs: list(object({ name, unit: text, min: number, max: number, initial: number }), 32),
      driver: name,
      rules: list(
        object({ request: list(byte, 256), reply: list(value, 256), state: name, next: name }, [
          'state',
          'next',
        ]),
        128,
        1,
      ),
    },
    ['$schema', 'rules', 'driver', 'category', 'view'],
  );
}
export function schemaFor(registry) {
  return {
    $schema: 'http://json-schema.org/draft-07/schema#',
    title: 'EDA-Cosim device v1',
    ...definitionFor(registry),
    oneOf: [{ required: ['driver'] }, { required: ['rules'] }],
  };
}

export function check(value, def, path = '$') {
  const fail = (reason) => {
    throw Error(path + ' ' + reason);
  };
  if (def.enum) {
    if (!def.enum.includes(value)) fail('允许值 ' + def.enum.join(', '));
  } else if (def.oneOf) {
    const isBus = !!def.oneOf[0]?.properties?.kind;
    const kind = isBus ? value?.kind : undefined;
    const variant = isBus
      ? def.oneOf.find((x) => x.properties.kind.enum[0] === kind)
      : def.oneOf[typeof value === 'number' ? 0 : 1];
    if (!variant) fail('不支持的协议');
    check(value, variant, path);
  } else if (def.type === 'array') {
    if (!Array.isArray(value) || value.length < def.minItems || value.length > def.maxItems)
      fail('数组长度不符');
    for (let i = 0; i < value.length; i++) check(value[i], def.items, path + '[' + i + ']');
  } else if (def.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('需要对象');
    for (const key of def.required) if (!Object.hasOwn(value, key)) fail('缺少 ' + key);
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(def.properties, key)) fail('未知字段 ' + key);
      check(value[key], def.properties[key], path + '.' + key);
    }
  } else if (def.type === 'string') {
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > def.maxLength ||
      (def.pattern && !new RegExp(def.pattern).test(value))
    )
      fail('字符串不符合规范');
  } else if (def.type === 'integer') {
    if (!Number.isInteger(value) || value < def.minimum || value > def.maximum) fail('需要范围内的整数');
  } else if (def.type === 'number') {
    if (!Number.isFinite(value)) fail('需要有限数字');
  } else fail('未实现的字段类型');
}

export { text, name, integer, constant, list, object };
