// Isolated experiment. No device, package, or engine is installed in the CLI.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createNodalSolver, PinChannel } from '../../core/solver/index.ts';

function bench(disconnected) {
  // One synthetic button with two extra contact pins, an external pulldown
  // and a series LED. The CPU is represented only by its two test terminals.
  const button = { uid: 'SW1', nets: ['', '3V3', 'A2', disconnected ? 'BROKEN' : 'KEY', 'B2'] };
  const led = { uid: 'D1', nets: ['', 'GND', 'ANODE'] };
  const series = { uid: 'R1', nets: ['', 'LIGHT', 'ANODE'], ohms: 330 };
  const pulldown = { uid: 'R2', nets: ['', 'KEY', 'GND'], ohms: 10000 };
  const load = new Map();
  const network = createNodalSolver({
    parts: [button, led, series, pulldown], switches: [button], sensors: [],
    leds: [led], resistors: [series, pulldown],
  }, { vdd: 3.3, resistance: load }, 1);
  let output, input;
  const channel = new PinChannel(new Map([[0, 'KEY'], [5, 'LIGHT']]), {
    pad: io => ({ high: io === 5 && output === true, low: io === 5 && output === false }),
    receive: levels => { input = levels.get(0); },
  });
  function solve(closed, ohms) {
    load.set('R1', ohms);
    const drivers = [];
    channel.stamp(drivers);
    network.drive(drivers, new Set(closed ? ['SW1'] : []), 0);
    channel.sample(network);
    channel.measure(network);
    assert.equal(channel.ports.get(0).quality, 'valid');
    assert.equal(channel.ports.get(5).quality, output === undefined ? 'floating' : 'valid');
    return { input, current: network.currents().get('D1') };
  }
  return { solve, drive: high => { output = high; } };
}

async function run(name, disconnected) {
  const file = fileURLToPath(new URL('./cpu.py', import.meta.url));
  const child = spawn('python3', ['-B', file, name, join(process.argv[2], name + '.bin')],
    { stdio: ['pipe', 'pipe', 'inherit'], timeout: 10000 });
  const done = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const rig = bench(disconnected);
  const currents = [];
  try {
    for (const [pressed, ohms] of [[false, 330], [true, 330], [true, 1000], [false, 1000]]) {
      const { input } = rig.solve(pressed, ohms);
      assert.equal(input, pressed && !disconnected);
      child.stdin.write(Number(input) + '\n');
      const frame = await lines.next();
      assert.equal(frame.done, false, 'CPU probe exited before reporting GPIOA_BSRR');
      const bsrr = Number(frame.value);
      assert.equal(bsrr, input ? 1 << 5 : 1 << 21);
      rig.drive(bsrr === 1 << 5);
      currents.push(Number(rig.solve(pressed, ohms).current.toFixed(3)));
    }
  } finally {
    child.stdin.end();
    const [code] = await done;
    assert.equal(code, 0);
  }
  assert.deepEqual(currents, disconnected ? [0, 0, 0, 0] : [0, 3.514, 1.25, 0]);
  console.log(name, disconnected ? '错接' : '正常', 'PA0 → 固件 → PA5，D1 电流 mA', currents);
}

for (const name of ['f401', 'c562']) {
  await run(name, false);
  await run(name, true);
}
