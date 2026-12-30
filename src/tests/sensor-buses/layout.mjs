// Serialize a placement recipe from registered components, not from a picture or a solved circuit.
import { readFile } from 'node:fs/promises';
import { installF103 } from '../../kernel/stm32f1/hal/index.ts';
import { installF429 } from '../../kernel/stm32f4/index.ts';
import { legacyEnvironment } from '../../kernel/sdk.ts';

installF103();
installF429();
const { labParts } = await import('../../extension/src/lab-parts.ts');
const { body } = await import('../../extension/src/registry.ts');
const model = process.argv[2];
const path = model === 'f103' ? '../../examples/f103/sensor-buses/circuit.json'
  : '../../examples/f429/sensor-buses/module.circuit.json';
if (!['f103', 'f429'].includes(model)) throw new Error('请选择 f103 或 f429');
const circuit = JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
const names = ['SCL', 'SDA', 'DHT_DATA', 'GY_CS', 'SCK', 'MOSI', 'MISO', 'FL_CS'];
const classroom = model === 'f103';
const rowsXY = { LX1:[665,573], LX2:[991,573], BP1:[665,458], OLED1:[1010,458], GY1:[665,288], FL1:[986,288], TH1:[330,336] };
const pullXY = {R1:[456,771],R2:[505,771],R3:[380,449],R4:[457,478],R5:[505,478]};
const buses = Object.fromEntries(names.map((net, i) => [net, {
  lane: 500 + 42 * i, pull: ({ SCL: 'R1', SDA: 'R2', DHT_DATA: 'R3', GY_CS: 'R4', FL_CS: 'R5' })[net],
}]));
const rows = ['LX1', 'LX2', 'BP1', 'TH1', 'GY1', 'FL1', 'OLED1'];
const parts = circuit.parts.map(part => {
  const spec = labParts.find(item => item.model === part.profile);
  const definition = legacyEnvironment.definition(part.profile);
  const terminals = Object.fromEntries(definition.pins.flatMap(pin => part.terminals[pin.role]
    ? [[pin.number, part.terminals[pin.role]]] : []));
  const y = 1220 - 152 * rows.indexOf(part.ref);
  const center = classroom ? (part.uid === 'U1' ? [320,605] : rowsXY[part.ref])
    : [part.uid === 'U1' ? 320 : 1060, part.uid === 'U1' ? 1390 : y];
  if (spec) return {
    ref: part.ref, uuid: spec.deviceId, addon: spec.attributes('system'), terminals,
    x: center[0], y: center[1], angle: part.ref === 'OLED1' ? 180 : 0,
  };
  const rail = Object.values(buses).find(bus => bus.pull === part.uid);
  if (rail) return { ref: part.ref, uuid: body('R').uuid, terminals, x: classroom ? pullXY[part.ref][0] : rail.lane, y: classroom ? pullXY[part.ref][1] : 1550, angle: 270, ohms: part.ohms };
  if (part.ohms && Object.values(terminals).includes('3V3') && Object.values(terminals).includes('GND'))
    return { ref: part.ref, uuid: body('R').uuid, terminals, x: 335, y: classroom ? 768 : 1550, angle: 0, ohms: part.ohms };
  const index = Number(part.uid.slice(1)) - (part.ohms ? 6 : 1);
  return {
    ref: part.ref, uuid: body(part.ohms ? 'R' : 'LED').uuid,
    terminals: part.ohms ? terminals : { 1: terminals['2'], 2: terminals['1'] },
    x: part.ohms ? 190 : 115, y: (classroom ? 617 : 1402) - 20 * index, angle: 180, ohms: part.ohms,
  };
});
console.log(JSON.stringify({ parts, buses, classroom, supply: { power: body('V').uuid, ground: body('G').uuid } }));
