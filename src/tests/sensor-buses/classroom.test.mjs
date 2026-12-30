import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createHost } from '../../cli/assembly.mjs';
import { experiment } from '../../cli/input.mjs';
import { verify } from '../../verification/index.mjs';

const example = new URL('../../examples/f103/sensor-buses/', import.meta.url);
const resources = process.env.PRELUDE_F103_BUS_RESOURCES
  ?? new URL('../../lab/stm32-f1/bus-class/', import.meta.url).pathname;
const read = async (dir, file) => JSON.parse(await readFile(new URL(file, dir), 'utf8'));

async function load() {
  return {
    circuit: await read(example, 'circuit.json'),
    case: await read(example, 'check.case.json'),
    assets: JSON.parse(await readFile(resources.replace(/\/$/, '') + '/f103-sensor-buses.assets.json', 'utf8')),
  };
}

test('F103 真实固件最终点亮四个验收指示灯', async () => {
  const result = await verify(await load(), { root: resources });
  assert.equal(result.status, 'pass', JSON.stringify(result.firstDifference));
});

test('F103 单根断线只熄灭对应的课堂验收灯', async () => {
  const host = createHost();
  for (const [ref, role, lamp] of [
    ['LX1', 'SDA', 'D1'], ['TH1', 'DATA', 'D2'], ['GY1', 'CS', 'D3'], ['FL1', 'CS', 'D4'],
  ]) {
    const spec = await load();
    spec.circuit.parts.find(part => part.ref === ref).terminals[role] = null;
    const run = await host.app.createSession(experiment(spec, resources));
    try {
      run.advanceTo(3500000);
      const currents = run.observe().currentsMA;
      for (const [uid, current] of Object.entries(currents))
        assert.equal(current > 3, uid !== lamp, `${ref}.${role} → ${uid}: ${current}`);
    } finally {
      run.stop();
    }
  }
});
