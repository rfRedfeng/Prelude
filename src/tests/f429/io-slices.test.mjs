import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { f429Engine } from '../../kernel/stm32f4/chip.ts';

const binary = readFileSync(new URL('../../lab/stm32-f4/stm32f429.wasm', import.meta.url));
const cuts = [1, 45, 450, 99999];
const tick = 720 / 16; // HSI, 16 MHz. This backend retires one instruction per HCLK.
const nops = 32;
const elapsedAtRead = nops + 1; // Include LDR itself, sampled at instruction completion.
const endCycles = 65;

// Small, deterministic Thumb programs with an explicit NOP count between
// enabling the peripheral and reading it. Keep compiler optimizations out.
function program(steps, readOffset) {
  const b = Buffer.alloc(112);
  b.writeUInt32LE(0x20030000);
  b.writeUInt32LE(0x08000009, 4);
  let pc = 8;
  const emit = op => { b.writeUInt16LE(op, pc); pc += 2; };
  for (const [index, [base, writes]] of steps.entries()) {
    const literal = 100 + index * 4;
    b.writeUInt32LE(base, literal);
    emit(0x4800 | ((literal - ((pc + 4) & ~3)) / 4)); // LDR r0, =base
    for (const [offset, value] of writes) {
      emit(0x2100 | value);                          // MOVS r1, #value
      emit(0x6001 | ((offset / 4) << 6));             // STR r1, [r0, #offset]
    }
  }
  const enabledAt = (pc - 8) / 2;
  for (let i = 0; i < nops; i++) emit(0xbf00);
  emit(0x6802 | ((readOffset / 4) << 6));             // LDR r2, [r0, #readOffset]
  emit(0xbf30);                                       // WFI
  emit(0xe7fe);                                       // B .
  assert.ok(pc <= 100);
  return { b, enabledAt };
}

async function readAtCuts(image, lastRegister, checkLast) {
  const readings = [];
  for (const cut of cuts) {
    const chip = await f429Engine.boot('stm32f429ig', image.b, async () => binary);
    try {
      const end = endCycles * tick;
      while (chip.cycles() < end) {
        const now = chip.cycles();
        chip.run(Math.min(end, now + cut));
        assert.ok(chip.cycles() > now && chip.cycles() <= end);
      }
      const regs = chip.debug.registers();
      assert.equal(regs[lastRegister], checkLast(endCycles - image.enabledAt));
      readings.push(regs.R2);
    }
    finally { chip.free(); }
  }
  return readings;
}

test('F429 · TIM3.CNT 在 LDR 完成时采样，分段不影响寄存器读数', async () => {
  const image = program([[0x40023840, [[0, 2]]], [0x40000400, [[0, 1]]]], 0x24);
  const actual = await readAtCuts(image, 'TIM3.CNT', elapsed => elapsed);
  assert.deepEqual(actual, cuts.map(() => elapsedAtRead));
});

function systick(period, offset) {
  return program([[0xe000e010, [[4, period - 1], [8, 0], [0, 5]]]], offset);
}

test('F429 · SysTick.VAL 的固件读取与时间片长度无关', async () => {
  const period = 200;
  const actual = await readAtCuts(systick(period, 8), 'SysTick.VAL', elapsed => period - elapsed);
  assert.deepEqual(actual, cuts.map(() => period - elapsedAtRead));
});

test('F429 · LDR 恰逢 SysTick 归零，读到 COUNTFLAG 后清除一次', async () => {
  const actual = await readAtCuts(systick(elapsedAtRead, 0), 'SysTick.CTRL', () => 5);
  assert.deepEqual(actual, cuts.map(() => 0x10005));
});
