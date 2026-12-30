import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main } from '../../cli/cosim.mjs';
import board from '../../examples/f429/circuit.json' with { type: 'json' };
import thermal from '../../core/circuit/examples/thermal.json' with { type: 'json' };

const root = fileURLToPath(new URL('../../', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'f429-sensor-'));
before(() => execFileSync('bash', ['examples/f429/sensor/build.sh', work], { cwd: root, stdio: 'inherit' }));
after(() => rmSync(work, { recursive: true, force: true }));

const circuit = variant => join(work, variant + '.circuit.json');
const load = variant => JSON.parse(readFileSync(circuit(variant), 'utf8'));

async function verify(variant, status) {
  const report = await main([
    'verify', '--resources', work, '--assets', join(work, 'sensor.assets.json'),
    '--circuit', circuit(variant), '--case', join(root, 'examples/f429/sensor/temperature.case.json'),
  ]);
  assert.equal(report.status, status, JSON.stringify(report.error ?? report.firstDifference));
  assert.equal(report.stopped, true);
  return report;
}

test('F429 · 只在空闲 PB6/PB7 接入已有 SHT31 和两只上拉，温湿度、有效帧与 D1 电流相符', async () => {
  const expected = structuredClone(board);
  const pins = expected.parts.find(p => p.uid === 'U1').terminals;
  assert.deepEqual([pins.PB6, pins.PB7], [null, null]);
  pins.PB6 = 'SCL';
  pins.PB7 = 'SDA';
  expected.parts.push(...thermal.parts.filter(p => ['R2', 'R3', 'U2'].includes(p.uid)));
  assert.deepEqual(load('sensor'), expected);

  const samples = (await verify('sensor', 'pass')).evidence.samples;
  assert.deepEqual(samples.map(s => s.devices.U2.reads), [1, 2, 3]);
  assert.deepEqual(samples.map(s => s.memory.map(m => m.value)), [[225, 535, 1], [300, 620, 2], [275, 450, 3]]);
  assert.deepEqual(samples.map(s => s.controllers.U1.registers['ADC1.conversions']), [0, 0, 0]);
  assert.deepEqual(samples.map(s => s.currentsMA.D1.toFixed(3)), ['0.000', '2.364', '0.000']);
});

test('F429 · 保留原固件、激励和上拉，仅断开 U2.SDA 应在首个采样点失败', async () => {
  const expected = load('sensor');
  expected.parts.find(p => p.uid === 'U2').terminals.SDA = null;
  assert.deepEqual(load('sensor-open'), expected);
  const report = await verify('sensor-open', 'fail');
  const first = report.firstDifference;
  assert.deepEqual([first.timeUs, first.uid, first.kind, first.expected.equals, first.actual],
    [25000, 'U2', 'reads', 1, 0]);
  for (const sample of report.evidence.samples) {
    assert.equal(sample.devices.U2.reads, 0);
    assert.equal(sample.memory[2].value, 0);
    assert.equal(sample.currentsMA.D1, 0);
  }
});
