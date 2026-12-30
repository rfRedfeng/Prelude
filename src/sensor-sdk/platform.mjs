import { standardRegistry, validate, schemaFor, bench } from './index.mjs';
import { identify, plan, diagram } from './diagram.mjs';

// One registry per workspace. Registration has no editor or firmware side effects.
export function platform(registry = standardRegistry()) {
  const lookup = (source) =>
    identify(
      registry.entries('device').map(([, d]) => d),
      source,
      registry,
    );
  function resolve(source) {
    const match = lookup(source);
    if (match.status !== 'identified') throw Error('未唯一匹配 ' + match.status);
    return registry.get('device', match.candidates[0].id);
  }
  return {
    registry,
    schema: () => schemaFor(registry),
    register(def) {
      validate(def, registry);
      registry.registerDevice(def.id, def);
    },
    identify: lookup,
    plan: (source) => plan(resolve(source), source, registry),
    bench: (id) => bench(registry.get('device', id), registry),
    page(sheet) {
      const page = diagram(sheet, registry);
      return { ...page, attach: (source, placed) => page.attach(resolve(source), source, placed) };
    },
  };
}
