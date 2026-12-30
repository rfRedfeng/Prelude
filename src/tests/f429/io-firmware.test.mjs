import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createNodalSolver, PinChannel } from '../../core/solver/index.ts';
import { event } from '../../kernel/port.ts';
import { f429Engine } from '../../kernel/stm32f4/chip.ts';
import { main } from '../../cli/cosim.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'f429-irq-'));
before(() => execFileSync('bash', ['examples/f429/io/build.sh', dir], { cwd: root, stdio: 'inherit' }));
after(() => rmSync(dir, { recursive: true, force: true }));

function assemble(chip) {
  const pads = { uid: 'U', nets: ['', 'PB0', 'PH2'] };
  const key = { uid: 'KEY1', nets: ['', 'GND', 'K2', 'PH2', 'K4'] };
  const r = { uid: 'R', nets: ['', '3V3', 'A'], ohms: 510 };
  const led = { uid: 'D', nets: ['', 'PB0', 'A'] };
  const board = { parts: [pads, key, r, led], switches: [key], resistors: [r], leds: [led], sensors: [] };
  const net = createNodalSolver(board, { vdd: 3.3, resistance: new Map() }, chip.cycles_per_us());
  const pins = new PinChannel(new Map([[16, 'PB0'], [114, 'PH2']]), chip);
  return function until(us, pressed = false) {
    const contacts = new Set(pressed ? ['KEY1'] : []);
    function solve() {
      const drivers = [];
      pins.stamp(drivers);
      net.drive(drivers, contacts, chip.cycles());
      pins.sample(net, chip.cycles());
    }
    solve();
    const deadline = us * chip.cycles_per_us();
    while (chip.cycles() < deadline) {
      const last = chip.cycles();
      if (chip.run(deadline) & event.pads) solve();
      assert.ok(chip.cycles() > last && chip.cycles() <= deadline);
    }
    return net.currents().get('D');
  };
}

for (const [variant, label] of [['key-ph2', 'PH2 上升沿触发'], ['key-pb2', '误配 PB2 不触发']]) {
  test('F429 固件 · ' + label + '，30 → 40 → 45 MHz 下 SysTick 始终保持 1 ms', async t => {
    const chip = await f429Engine.boot('stm32f429ig', readFileSync(join(dir, variant + '.bin')),
      async file => readFileSync(join(dir, file)));
    t.after(() => chip.free());
    const until = assemble(chip);
    const regs = chip.debug.registers;
    const word = offset => Buffer.from(Array.from({ length: 4 }, (_, i) =>
      chip.debug.peek(0x20000100 + offset + i))).readUInt32LE();
    const releases = variant === 'key-ph2' ? 1 : 0;
    assert.equal(regs()['RCC.HCLK'], 16);
    assert.equal(until(60), 0);
    assert.equal(regs()['GPIOH.IDR'] & 4, 4);
    assert.equal(until(100, true), 0);
    assert.equal(regs()['GPIOH.IDR'] & 4, 0);
    assert.equal(chip.interruptCounts()[8], 0);
    const ma = until(180);
    assert.equal(regs()['GPIOH.IDR'] & 4, 4);
    assert.equal(regs()['EXTI.PR'], 0);
    assert.equal(regs()['GPIOB.ODR'] & 1, 1 - releases);
    assert.equal(chip.interruptCounts()[8], releases);
    assert.equal(word(8), releases);
    assert.ok(Math.abs(ma - 1300 / 550 * releases) < 1e-5);
    for (const [step, mhz] of [30, 40, 45].entries()) {
      const base = step * 2000;
      until(base + 990);
      assert.equal(word(0), mhz);
      assert.equal(word(12) & 15, 10); // SW and SWS both select the PLL
      assert.equal(regs()['RCC.HCLK'], mhz);
      assert.equal(regs()['RCC.PCLK1'], mhz / 4);
      assert.equal(regs()['RCC.PCLK2'], mhz / 2);
      assert.equal(regs()['SysTick.LOAD'], mhz * 1000 - 1);
      assert.equal(word(4), 2 * step);
      until(base + 1070);
      assert.equal(word(4), 2 * step + 1);
      until(base + 1990);
      assert.equal(word(4), 2 * step + 1);
      until(base + 2070);
      assert.equal(word(4), 2 * step + 2);
      assert.equal(chip.interruptCounts()[-1], word(4));
      assert.equal(regs().IPSR, 0);
    }
    until(6100, true);
    assert.equal(until(6200), 0);
    assert.equal(chip.interruptCounts()[8], 2 * releases);
    assert.equal(word(8), 2 * releases);
  });
}

test('F429 CLI · 同一电路和验收条件，误配 PB2 时能定位 PH2 已释放但无中断', async () => {
  const verify = variant => main(['verify', '--resources', dir, '--assets', join(dir, variant + '.assets.json'),
    '--circuit', join(root, 'examples/f429/circuit.json'),
    '--case', join(root, 'examples/f429/io/key-clock.case.json')]);
  const wrong = await verify('key-pb2');
  assert.equal(wrong.status, 'fail');
  const first = wrong.firstDifference;
  assert.deepEqual([first.timeUs, first.kind, first.irq, first.actual], [180, 'interrupts', 8, 0]);
  const sample = wrong.evidence.samples[first.step].controllers.U1;
  assert.equal(sample.ports[114].level, true);
  assert.equal(sample.registers['SYSCFG.EXTICR1'], 0x100);
  const repaired = await verify('key-ph2');
  assert.equal(repaired.status, 'pass', JSON.stringify(repaired.firstDifference));
  assert.equal(repaired.hashes.case, wrong.hashes.case);
  assert.equal(repaired.hashes.circuit, wrong.hashes.circuit);
  assert.equal(repaired.evidence.samples[first.step].controllers.U1.registers['SYSCFG.EXTICR1'], 0x700);
});
