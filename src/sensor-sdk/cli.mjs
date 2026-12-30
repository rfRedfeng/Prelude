// JSON in, JSON out. This is a developer tool, not a companion service.
import { readFileSync } from 'node:fs';
import { validate } from './index.mjs';
import { platform } from './platform.mjs';

const read = (path) => JSON.parse(readFileSync(path === '-' ? 0 : path, 'utf8'));
function execute(action, def, scenario) {
  const kit = platform();
  const { registry } = kit;
  if (action === 'schema') return kit.schema();
  if (action === 'validate') return validate(def, registry);
  if (def !== undefined) for (const entry of Array.isArray(def) ? def : [def]) kit.register(entry);
  if (action === 'list') {
    return Object.fromEntries(
      ['protocol', 'category', 'view', 'driver', 'device'].map((t) => [t, registry.list(t)]),
    );
  }
  if (action === 'identify') return kit.identify(scenario.source);
  if (action === 'plan') return kit.plan(scenario.source);
  if (action !== 'run' && action !== 'verify')
    throw Error('支持 list、schema、validate、identify、plan、verify、run');
  const unit =
    action === 'run'
      ? kit.bench(def.id)
      : kit.page(scenario.sheet).attach(scenario.source, scenario.placed);
  const results = scenario.steps.map((step) => {
    switch (step.op) {
      case 'action':
        return unit.action(step);
      case 'set':
        unit.set(step.name, step.value);
        return { status: 'set' };
      case 'reset':
        unit.reset();
        return { status: 'reset' };
      case 'transact':
        return unit.transact(step);
      default:
        throw Error('未知操作');
    }
  });
  return { id: unit.model ?? def.id, level: action === 'run' ? 'transaction' : 'snapshot', results };
}
try {
  const [action, path, scenario] = process.argv.slice(2);
  const data = execute(action, path && read(path), scenario && read(scenario));
  console.log(JSON.stringify({ ok: true, data }));
} catch (e) {
  console.log(JSON.stringify({ ok: false, error: e.message }));
  process.exitCode = 1;
}
