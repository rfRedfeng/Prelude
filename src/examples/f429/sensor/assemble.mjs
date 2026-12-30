// Reuse the add-on from the F103 thermal experiment. The processor and its
// firmware stay on the F429 board. All communication goes through the nets.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import board from '../circuit.json' with { type: 'json' };
import thermal from '../../../core/circuit/examples/thermal.json' with { type: 'json' };

const circuit = structuredClone(board);
const pins = circuit.parts.find(p => p.uid === 'U1').terminals;
if (pins.PB6 !== null || pins.PB7 !== null) throw Error('PB6 或 PB7 已有接线');
pins.PB6 = 'SCL';
pins.PB7 = 'SDA';
for (const uid of ['R2', 'R3', 'U2']) {
  const part = thermal.parts.find(p => p.uid === uid);
  if (!part || circuit.parts.some(p => p.uid === uid)) throw Error('无法装入 ' + uid);
  circuit.parts.push(structuredClone(part));
}
const save = name => writeFileSync(join(process.argv[2], name), JSON.stringify(circuit, null, 2) + '\n');
save('sensor.circuit.json');
circuit.parts.find(p => p.uid === 'U2').terminals.SDA = null;
save('sensor-open.circuit.json');
