// One project and one external circuit; no chip-specific mock peripherals.
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { familyPackages } from '../../../kernel/families/index.ts';
import { espModels } from '../../../kernel/ESP/esp.ts';
import { espPackage } from '../../../kernel/ESP/package.ts';

const root = new URL('../../../', import.meta.url);
const dir = new URL('lab/upstream/esp/fixtures/', root);
const template = JSON.parse(readFileSync(new URL('core/circuit/examples/button.json', root)));
const packages = new Map([
  ['c3', espPackage('C3')], ['s3', espPackage('S3')],
  ...familyPackages(new Set(espModels.map(m => m.id))).map(pkg => [pkg.backend.assets[0].split('.')[0], pkg]),
]);
const pins = Object.assign({}, ...['kernel/debug-assets.json', 'kernel/families/assets.json'].map(name =>
  JSON.parse(readFileSync(new URL(name, root)))));
const digest = data => createHash('sha256').update(data).digest('hex');
mkdirSync(dir, { recursive: true });
const requested = process.argv.slice(2);
for (const key of requested.length ? requested : packages.keys()) {
  if (!packages.has(key)) throw Error('Unknown chip ' + key);
  const { device, target, backend } = packages.get(key);
  const circuit = structuredClone(template);
  const cpu = circuit.parts.find(p => p.uid === 'U1');
  cpu.profile = device.id;
  const nets = { VDD: '3V3', EN: '3V3', GND: 'GND', EP: 'GND', IO4: 'KEY', IO5: 'LIGHT', IO2: 'PULSE' };
  cpu.terminals = Object.fromEntries(device.pins.map(p => [p.role, nets[p.role] ?? null]));
  const asset = key + '-gpio.bin';
  const resources = [...backend.assets, asset].map(id => {
    const local = new URL('../' + key + '.bin', dir);
    const bytes = readFileSync(id === asset && existsSync(local) ? local : new URL('lab/debug-engines/' + id, root));
    const sha256 = digest(bytes);
    if (id !== asset && pins[id] && pins[id] !== sha256) throw Error('Unexpected engine ' + id);
    writeFileSync(new URL(id, dir), bytes);
    return { id, sha256 };
  });
  const firmware = [{ uid: 'U1', target: target.id, engine: target.engine, asset }];
  const write = (suffix, data) => writeFileSync(new URL(key + suffix + '.json', dir), JSON.stringify(data, null, 2) + '\n');
  write('', circuit);
  write('.assets', { version: 1, resources, firmware });
  console.log(key, resources.at(-1).sha256);
}
