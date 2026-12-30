import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { execute, load } from '../../cli/index.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = join(repo, 'lab/display');
const files = {
  assets: join(root, 'screens.assets.json'),
  circuit: join(repo, 'examples/display/circuit.json'),
  case: join(repo, 'examples/display/steps.json'),
};

before(() => execFileSync('bash', ['examples/display/build.sh'], { cwd: repo, stdio: 'inherit' }));

const display = (sample, uid) => sample.displays.find(d => d.uid === uid);
const pixel = (d, x, y) => !!(d.pixels[y * Math.ceil(d.width / 8) + (x >> 3)] & (128 >> (x & 7)));
const ack = ({ controllers: { U1: { ports } } }) => [ports[5].level, ports[6].level];

function checkOled(d, high) {
  assert.deepEqual([d.profile, d.on, d.width, d.height, d.pixels.length],
    ['oled.ssd1306-i2c', true, 128, 64, 1024]);
  // The slide switch is drawn by the firmware in page-oriented RAM.
  assert.equal(pixel(d, 95, 42), !high);
  assert.equal(pixel(d, 115, 42), high);
}

function checkLcd(d, row) {
  assert.deepEqual([d.profile, d.on, d.backlight, d.width, d.height, d.pixels.length],
    ['lcd.hd44780-pcf8574', true, true, 96, 18, 216]);
  assert.deepEqual(d.lines, ['STM32F103  READY', row]);
  assert.ok(d.pixels.some(Boolean));
}

test('F103 软件 I²C · 两屏顺序点亮，按下、保持、松开时同步显示 PA0 及计数', async () => {
  const { initial, samples, stopped } = await execute(await load(files), { root });
  assert.equal(stopped, true);
  assert.equal(initial.displays.length, 2);
  for (const d of initial.displays) {
    assert.equal(d.writes, 0);
    assert.ok(!d.pixels.some(Boolean));
  }
  const [loading, low, high, held, released] = samples;
  checkLcd(display(loading, 'U3'), 'PA0 LOW    #0000');
  assert.equal(display(loading, 'U2').on, false);
  assert.deepEqual(ack(loading), [false, true]);

  const frames = [low, high, released];
  const rows = ['PA0 LOW    #0000', 'PA0 HIGH   #0001', 'PA0 LOW    #0002'];
  for (const [i, frame] of frames.entries()) {
    const oled = display(frame, 'U2'), lcd = display(frame, 'U3');
    assert.deepEqual(ack(frame), [true, true]);
    checkOled(oled, i === 1);
    checkLcd(lcd, rows[i]);
    assert.deepEqual([oled.transactions, oled.writes], [4 + 3 * i, 1055 + 1036 * i]);
    assert.deepEqual([lcd.transactions, lcd.writes], [82 + 34 * i, 246 + 102 * i]);
  }
  assert.deepEqual(held.displays, high.displays);
  // Same input level again, but the counter pixels must have changed.
  for (const uid of ['U2', 'U3'])
    assert.notDeepEqual(display(low, uid).pixels, display(released, uid).pixels);
});

for (const uid of ['U2', 'U3']) {
  test(`F103 软件 I²C · 只断开 ${uid}.SDA，该屏无 ACK，另一块屏继续更新`, async () => {
    const data = await load(files);
    data.circuit.parts.find(p => p.uid === uid).terminals.SDA = null;
    const { samples: [, low, high] } = await execute(data, { root });
    for (const sample of [low, high]) {
      assert.ok(sample.warnings.some(w => w.includes(uid) && w.includes('SDA')));
      const d = display(sample, uid);
      assert.deepEqual([d.transactions, d.writes, d.on], [0, 0, false]);
      assert.ok(!d.pixels.some(Boolean));
      assert.deepEqual(ack(sample), [uid !== 'U2', uid !== 'U3']);
      if (uid === 'U2') checkLcd(display(sample, 'U3'), sample === high ? 'PA0 HIGH   #0001' : 'PA0 LOW    #0000');
      else checkOled(display(sample, 'U2'), sample === high);
    }
  });
}

test('F103 软件 I²C · 缺任意一只总线上拉时两屏都不应亮，固件不误报 ACK', async () => {
  for (const uid of ['R1', 'R2']) {
    const data = await load(files);
    data.circuit.parts = data.circuit.parts.filter(p => p.uid !== uid);
    data.case.steps = [{ us: 350000 }];
    const { samples: [sample] } = await execute(data, { root });
    assert.deepEqual(ack(sample), [false, false]);
    assert.ok(sample.warnings.some(w => w.includes('上拉')));
    for (const d of sample.displays)
      assert.deepEqual([d.transactions, d.writes, d.on], [0, 0, false]);
  }
});
