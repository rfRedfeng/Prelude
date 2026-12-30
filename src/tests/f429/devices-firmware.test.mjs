import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { f429Engine } from '../../kernel/stm32f4/chip.ts';
import { createNodalSolver, PinChannel } from '../../core/solver/index.ts';
import { decode } from '../../core/measurement/decode.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
function compile(source) {
  const dir = mkdtempSync(join(tmpdir(), 'f429-devices-'));
  const local = join(root, 'lab/stm32-f1/cross/usr/bin/arm-none-eabi-');
  const arm = process.env.CROSS_COMPILE || (existsSync(local + 'gcc') ? local : 'arm-none-eabi-');
  const elf = join(dir, 'lesson.elf'), bin = join(dir, 'lesson.bin');
  try {
    execFileSync(arm + 'gcc', ['-mcpu=cortex-m4', '-mthumb', '-mfloat-abi=soft',
      '-Os', '-Wall', '-Wextra', '-Werror', '-ffreestanding', '-nostdlib',
      '-Wl,--build-id=none,--defsym=ram_bytes=196608', '-Texperiments/stm32-families/flash.ld',
      join('examples/f429/devices', source), '-o', elf], { cwd: root, stdio: 'inherit' });
    execFileSync(arm + 'objcopy', ['-O', 'binary', elf, bin], { stdio: 'inherit' });
    return new Uint8Array(readFileSync(bin));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('F429 固件 · ADC→USART1→电路→中断、PWM 和 IWDG 跨复位 RTC', async t => {
  const chip = await f429Engine.boot('stm32f429ig', compile('lesson.c'),
    async name => new Uint8Array(readFileSync(join(root, 'lab/stm32-f4', name))));
  t.after(() => chip.free());
  const us = chip.cycles_per_us();
  const word = i => [0, 1, 2, 3].reduce((v, b) => v + chip.debug.peek(0x20000000 + 4 * i + b) * 256 ** b, 0);
  const taps = new Map([[9, 'UART'], [10, 'UART'], [16, 'CH3'], [17, 'CH4']]);
  const pull = { uid: 'R', nets: ['', '3V3', 'UART'], ohms: 10000 };
  const part = { uid: 'U', nets: ['', ...taps.values()] };
  const net = createNodalSolver({ parts: [part, pull], resistors: [pull], leds: [], switches: [], sensors: [] },
    { vdd: 3.3, resistance: new Map() }, us);
  const port = new PinChannel(taps, chip);
  const rows = [];
  function solve() {
    const now = chip.cycles();
    const branches = [];
    port.stamp(branches);
    net.drive(branches, new Set(), now);
    port.sample(net, now);
    rows.push([Math.round(now * 1e6 / us), net.voltage('UART', 'GND'),
      net.voltage('CH3', 'GND'), net.voltage('CH4', 'GND'), null]);
  }
  function run(end) {
    for (let i = 0; chip.cycles() < end; i++) {
      assert.ok(i < 20000, '固件未进入等待中断状态');
      if (chip.run(end)) solve();
    }
  }
  solve();
  run(2000 * us);
  const regs = chip.debug.registers();
  assert.equal(regs['ADC1.conversions'], 1);
  assert.equal(chip.interruptCounts()[18], 1);
  assert.equal(word(1), 943);
  const expected = 'T=25.0C';
  assert.equal(chip.uart(), expected);
  assert.equal(word(2), expected.length);
  assert.equal(chip.interruptCounts()[37], expected.length);
  assert.equal(Array.from(expected, (_, i) => String.fromCharCode(word(3 + i))).join(''), expected);
  const frames = decode(rows, 2000e6, { protocol: 'uart', x: 1, baud: 115200, threshold: 1.65 });
  assert.equal(frames.map(frame => String.fromCharCode(parseInt(frame.data, 16))).join(''), expected);
  assert.equal(regs['TIM3.updates'], 10);
  assert.equal(chip.interruptCounts()[29], 10);
  assert.equal(word(0), 10);
  for (const [index, width] of [[2, 50], [3, 25]]) {
    const edges = rows.filter((row, i) => i && (row[index] > 1.65) !== (rows[i - 1][index] > 1.65));
    const falling = edges.filter(row => row[index] < 1.65);
    assert.equal(falling.length, 10);
    for (let i = 1; i < falling.length; i++) assert.equal(falling[i][0] - falling[i - 1][0], 100e6);
    // The first high starts at UG before CEN. Measure the next nine full pulses.
    for (const row of falling.slice(1)) assert.equal(row[0] - edges[edges.indexOf(row) - 1][0], width * 1e6);
  }
  assert.equal(regs['IWDG.feeds'], 1);
  run(3_000_000 * us);
  assert.equal(chip.debug.registers()['IWDG.resets'], 0);
  run(3_010_000 * us);
  assert.equal(chip.debug.registers()['IWDG.resets'], 1);
  assert.equal(word(0), 0xcafe);
  assert.equal(word(1), 2);
  assert.equal(word(2), 0x248229);
});

for (const feed of [false, true]) {
  test('F429 固件 · SysTick 和 TIM3 各翻一灯、半秒打印日历，' + (feed ? '按 WAKE 喂狗' : '不喂狗'), async t => {
    const chip = await f429Engine.boot('stm32f429ig', compile('time.c'),
      async name => new Uint8Array(readFileSync(join(root, 'lab/stm32-f4', name))));
    t.after(() => chip.free());
    const us = chip.cycles_per_us(), edges = [[], []];
    const on = [false, false];
    function run(endUs, pressed = false) {
      const end = endUs * us;
      chip.receive(new Map([[0, pressed]]), new Map([[0, pressed ? 3.3 : 0]]), 3.3);
      for (let i = 0; chip.cycles() < end; i++) {
        assert.ok(i < 60000, '固件未进入等待中断状态');
        if (!chip.run(end)) continue;
        for (const channel of [0, 1]) {
          const low = chip.pad(16 + channel).low;
          if (on[channel] === low) continue;
          edges[channel].push(chip.cycles() / us);
          on[channel] = low;
        }
      }
    }
    run(990000);
    assert.equal(chip.uart(), '23:59:59\n');
    run(1010000, feed);
    run(2510000);
    assert.equal(chip.uart(), '00:00:00\n00:00:00\n00:00:01\n00:00:01\n');
    assert.equal(chip.interruptCounts()[29], 5);
    assert.equal(chip.interruptCounts()[-1], 2509);
    for (const channel of edges) {
      assert.equal(channel.length, 5);
      for (let i = 1; i < channel.length; i++)
        assert.ok(Math.abs(channel[i] - channel[i - 1] - 500000) < 5);
    }
    for (let i = 0; i < 5; i++) assert.ok(Math.abs(edges[0][i] - edges[1][i]) < 5);
    const regs = chip.debug.registers;
    assert.equal(regs()['IWDG.feeds'], Number(feed));
    run(3100000);
    assert.equal(regs()['IWDG.resets'], Number(!feed));
    run(4100000);
    assert.equal(regs()['IWDG.resets'], 1);
    assert.ok(regs()['RCC.CSR'] & (1 << 29));
    assert.equal(regs()['RTC.DR'], 0x248229);
    assert.equal(chip.debug.peek(0x20000000), feed ? 3 : 2);
    assert.deepEqual(on, [true, true]);
  });
}
