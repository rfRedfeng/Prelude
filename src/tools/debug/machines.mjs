// Assemble examples from real linked firmware. No implicit fallback to the old CPU ports.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { machinePackages } from '../../kernel/families/index.ts';
const root = new URL('../../', import.meta.url);
const dir = new URL('lab/debug-engines/', root);
const read = file => readFileSync(new URL(file, root));
const load = file => JSON.parse(read(file));
const write = (name, data) => writeFileSync(new URL(name, dir), data);
const save = (name, data) => write(name + '.json', JSON.stringify(data, null, 2) + '\n');
const hash = data => createHash('sha256').update(data).digest('hex');
const template = load('core/circuit/examples/button.json');
const probes = load('lab/upstream/alternate/probes/manifest.json');
const cube = load('tests/upstream/cube/images.json');
const resources = load('kernel/stm32/machine/assets.json');
for (const [file, digest] of Object.entries(resources))
  if (hash(readFileSync(new URL(file, dir))) !== digest) throw Error(file);
const index = {};
for (const {device, target, backend} of machinePackages()) {
  const key = target.id.split('.')[0];
  function fixture(name, file, info, output = 'PA5') {
    const bytes = read(file);
    if (hash(bytes) !== info.sha256) throw Error(file);
    target.inspect(bytes);
    const circuit = structuredClone(template);
    const part = circuit.parts.find(p => p.uid === 'U1');
    part.profile = device.id;
    const nets = { VDD:'3V3', NRST:'3V3', GND:'GND', EP:'GND', PA0:'KEY', [output]:'LIGHT' };
    part.terminals = Object.fromEntries(device.pins.map(p => [p.role, nets[p.role] ?? null]));
    const asset = name + '.bin';
    write(asset, bytes);
    save(name, circuit);
    save(name + '.assets', {
      version:1, firmware:[{uid:'U1', asset, target:target.id, engine:target.engine}],
      resources:[...backend.assets.map(id => ({id, sha256:resources[id]})), {id:asset, sha256:info.sha256}],
    });
    index[name] = {target:target.id, profile:device.id, output, architecture:target.architecture, tag:info.tag};
  }
  fixture('soc-' + key.slice(5), 'lab/upstream/alternate/probes/' + key + '.bin', probes[key]);
  for (const [kind, info] of Object.entries(cube)) if (info.chip === key)
    fixture('cube-' + kind, 'lab/upstream/cube/' + kind + '.bin', info,
      ({f411ve:'PD12', stock:'PC14', dma:'PC14', tim3:'PA6'})[kind]);
}
for (const key of ['c3','s3', ...load('kernel/families/esp.json').map(m => m.key)]) {
  const name = key + '-gpio';
  // A clean kit carries the reviewed images only once, alongside the circuits.
  const fresh = existsSync(new URL('lab/upstream/esp/fixtures/', root));
  const base = fresh ? 'lab/upstream/esp/fixtures/' + key : 'lab/debug-engines/' + name;
  const info = load(base + '.assets.json');
  if (fresh) write(name + '.bin', read(base + '-gpio.bin'));
  for (const row of info.resources)
    if (hash(readFileSync(new URL(row.id, dir))) !== row.sha256) throw Error(row.id);
  save(name, load(base + '.json'));
  save(name + '.assets', info);
  index[name] = {target:info.firmware[0].target, output:'IO5'};
}
// Share one physical pair of open-drain nets. No controller calls a device
// driver directly. Both LED branches are independent loads in the solver.
const thermalName = 'cube-thermal';
const app = read('lab/upstream/cube/thermal.bin');
const source = load('lab/debug-engines/f103.json');
const controller = load('lab/debug-engines/cube-led.json').parts.find(p => p.uid === 'U1');
Object.assign(controller.terminals, { PA0:null, PB6:'SCL', PB7:'SDA', PA6:'PWM' });
source.parts = source.parts.map(p => p.uid === 'U1' ? controller : p);
source.parts.push(
  { uid:'U3', ref:'U3', profile:'oled.ssd1306-i2c', version:1, terminals:{VCC:'3V3', GND:'GND', SDA:'SDA', SCL:'SCL'} },
  { uid:'R4', ref:'R4', profile:'generic.resistor', version:1, terminals:{P:'PWM',N:'ANODE2'}, ohms:330 },
  { uid:'D2', ref:'D2', profile:'xinglight.green', version:1, terminals:{A:'ANODE2',K:'GND'} }
);
const info = load('lab/debug-engines/cube-led.assets.json');
const fw = info.firmware[0];
const row = info.resources.find(r => r.id === fw.asset);
row.id = fw.asset = thermalName + '.bin';
row.sha256 = hash(app);
write(fw.asset, app);
save(thermalName, source);
save(thermalName + '.assets', info);
index[thermalName] = {target:fw.target, profile:controller.profile, output:'PA5 + PA6'};
save('machines', index);
console.log(Object.keys(index).length, 'machine examples');
