import assert from 'node:assert/strict';
import test from 'node:test';
import { createNodalSolver, PinChannel } from '../../core/solver/index.ts';
import { decode } from '../../core/measurement/decode.mjs';
import { F429IO } from '../../kernel/stm32f4/io.ts';
import { F429Devices } from '../../kernel/stm32f4/devices.ts';

const TIM3 = 0x40000400, RTC = 0x40002800, IWDG = 0x40003000, PWR = 0x40007000;
const USART = 0x40011000, ADC = 0x40012000, PA = 0x40020000, PB = 0x40020400;
const RCC = 0x40023800, APB1 = RCC + 64, APB2 = RCC + 68, AHB1 = RCC + 48;
const BDCR = RCC + 112, CSR = RCC + 116, ISER = 0xe000e100;
const us = 720, second = 720e6;

function create(previous, start = 0) {
  const io = new F429IO();
  const d = new F429Devices(io, previous, start);
  io.advance(start);
  let now = start;
  const target = address => d.handles(address) ? d : io;
  const write = (address, value, size = 4) => {
    target(address).write(address, size, value);
    d.sample(now);
  };
  const read = address => target(address).read(address, 4);
  function advance(to) {
    for (let i = 0; now < to; i++) {
      assert.ok(i < 5000);
      const tick = Math.min(to, io.next, d.next);
      assert.ok(tick > now);
      now = tick;
      d.advance(tick);
      io.advance(tick);
      d.sample(tick);
    }
  }
  return { io, d, write, read, advance };
}

function loopback(connected) {
  const { d, io, read, write, advance } = create();
  const taps = new Map([[9, 'TX'], [10, connected ? 'TX' : 'RX']]);
  const pull = { uid: 'R', nets: ['', '3V3', taps.get(10)], ohms: 10000 };
  const part = { uid: 'U', nets: ['', ...taps.values()] };
  const net = createNodalSolver({ parts: [part, pull], resistors: [pull], leds: [], switches: [], sensors: [] },
    { vdd: 3.3, resistance: new Map() }, us);
  const port = new PinChannel(taps, io);
  const rows = [];
  function solve(t) {
    const branches = [];
    port.stamp(branches);
    net.drive(branches, new Set(), t);
    port.sample(net, t);
    d.sample(t);
    rows.push([Math.round(t * 1e6 / us), net.voltage('TX', 'GND'), net.voltage(taps.get(10), 'GND'), null, null]);
  }
  write(AHB1, 1);
  write(APB2, 16);
  write(PA, 2 << 18 | 2 << 20);
  write(PA + 36, 7 << 4 | 7 << 8);
  write(USART + 8, 139);
  write(USART + 12, 0x202c);
  write(ISER + 4, 32);
  solve(0);
  advance(us);
  write(USART + 4, 0x55, 1);
  write(USART + 4, 0x41, 1);
  assert.equal(read(USART) & 192, 0);
  solve(us);
  const received = [];
  while (d.next !== Infinity) {
    const now = d.next;
    advance(now);
    solve(now);
    if (read(USART) & 32) {
      assert.equal(io.takeIrq(), 37);
      assert.equal(d.snapshot()['USART1.SR'] & 32, 32);
      received.push(read(USART + 4));
      assert.equal(read(USART) & 32, 0);
      io.complete(37);
    }
  }
  assert.equal(d.uart(), 'UA');
  assert.equal(d.uart(), '');
  assert.equal(read(USART), 192);
  const parse = x => decode(rows, rows.at(-1)[0], { protocol: 'uart', x, baud: 115200, threshold: 1.65 })
    .map(frame => frame.data);
  assert.deepEqual(parse(1), ['55', '41']);
  assert.deepEqual(parse(2), connected ? ['55', '41'] : []);
  assert.deepEqual(received, connected ? [85, 65] : []);
}

test('F429 USART1 · PA9 和 PA10 通过同一个求解网络传输两帧，逻辑分析仪独立解码', () => loopback(true));
test('F429 USART1 · 跳线断开后仍有本地 TX 记录，远端无帧且无 RXNE', () => loopback(false));

test('F429 TIM3 · PSC 影子、更新中断、按分段时钟累积 500 ms、写零清 UIF', () => {
  const { write, read, io, advance } = create();
  write(APB1, 2);
  write(TIM3 + 40, 1599, 2);
  write(TIM3 + 44, 4999, 2);
  write(TIM3 + 20, 1);
  assert.equal(read(TIM3 + 16) & 1, 1);
  write(TIM3 + 16, 0);
  write(ISER, 1 << 29);
  write(TIM3 + 12, 1);
  write(TIM3, 1);
  advance(second / 2 - 1);
  assert.equal(read(TIM3 + 36), 4999);
  assert.equal(io.takeIrq(), undefined);
  advance(second / 2);
  assert.equal(read(TIM3 + 36), 0);
  assert.equal(io.takeIrq(), 29);
  io.complete(29);
  assert.equal(io.takeIrq(), 29); // Leaving UIF high asserts the IRQ again.
  write(TIM3 + 16, 0);
  io.complete(29);
  advance(second * 0.75);
  write(RCC + 8, 5 << 10); // 16 MHz AHB, 4 MHz APB1, TIMPRE=0 -> 8 MHz timer.
  assert.equal(io.clocks.tim3, 8);
  advance(second * 1.25 - 1);
  assert.equal(read(TIM3 + 36), 4999);
  advance(second * 1.25);
  assert.equal(io.takeIrq(), 29);
});

test('F429 TIM3 · PB0 CH3 和 PB1 CH4 独立 PWM，CCR4 缓冲到更新，复用错误不驱动', () => {
  const { io, write, advance } = create();
  write(AHB1, 2);
  write(APB1, 2);
  write(PB, 10);
  write(PB + 32, 0x22);
  write(TIM3 + 40, 15);
  write(TIM3 + 44, 99);
  write(TIM3 + 28, 0x6870); // PWM2 CH3 and PWM1 preload CH4
  write(TIM3 + 60, 50);
  write(TIM3 + 64, 25);
  write(TIM3 + 32, 0x1100);
  write(TIM3 + 20, 1);
  write(TIM3, 1);
  const levels = () => [io.pad(16).high, io.pad(17).high];
  assert.deepEqual(levels(), [false, true]);
  advance(23 * us);
  write(TIM3 + 60, 80); // Writing only CCR3 must not affect PB1.
  advance(25 * us);
  assert.deepEqual(levels(), [false, false]);
  write(TIM3 + 60, 50);
  write(TIM3 + 64, 75);
  assert.deepEqual(levels(), [false, false]);
  advance(50 * us);
  assert.deepEqual(levels(), [true, false]);
  advance(150 * us);
  assert.deepEqual(levels(), [true, true]);
  advance(175 * us);
  assert.deepEqual(levels(), [true, false]);
  write(PB + 32, 0x12);
  assert.equal(io.pad(17).low, false);
  assert.equal(io.pad(17).high, false);
});

test('F429 IWDG · 3 秒超时，1 秒喂狗后推迟复位，主频切换不改变 LSI 截止时间', () => {
  for (const feed of [false, true]) {
    const { write, read, d, advance } = create();
    write(IWDG + 4, 7);
    assert.equal(read(IWDG + 4), 0);
    write(IWDG, 0x5555, 2);
    write(IWDG + 4, 3);
    write(IWDG + 8, 2999);
    write(IWDG, 0xcccc);
    advance(3 * us);
    assert.equal(d.next, 3 * second + 3 * us);
    advance(second);
    if (feed) write(IWDG, 0xaaaa);
    write(RCC + 8, 8 << 4);
    advance(3_100_000 * us);
    assert.equal(d.resetRequested, !feed);
    advance(4_100_000 * us);
    assert.equal(d.resetRequested, true);
    const reset = create(d, 4_100_000 * us);
    assert.ok(reset.read(CSR) & 1 << 29);
    assert.equal(reset.d.resetRequested, false);
    reset.write(CSR, 1 << 24);
    assert.equal(reset.read(CSR) & 1 << 29, 0);
  }
});

test('F429 RTC · LSE、写保护、跨闰日、TR 锁存 DR、备份域保留和清除', () => {
  const { write, read, d, advance } = create();
  write(APB1, 1 << 28);
  write(BDCR, 0x8101);
  assert.equal(read(BDCR), 0);
  write(PWR, 256);
  write(BDCR, 0x8101);
  write(RTC + 12, 128);
  assert.equal(read(RTC + 12) & 128, 0);
  write(RTC + 36, 0xca);
  write(RTC + 36, 0x53);
  write(RTC + 12, 128);
  assert.equal(read(RTC + 12) & 64, 0);
  advance(16 * us);
  assert.equal(read(RTC + 12) & 64, 64);
  write(RTC + 16, 0x7f00ff);
  write(RTC + 4, 0x246228);
  write(RTC, 0x235959);
  write(RTC + 12, 0);
  write(RTC + 36, 255);
  write(RTC + 80, 0x12345678);
  advance(16 * us + second / 2);
  assert.equal(read(RTC), 0x235959);
  advance(16 * us + second);
  assert.equal(read(RTC + 4), 0x246228);
  assert.equal(read(RTC), 0);
  assert.equal(read(RTC + 4), 0x248229);
  const after = create(d, 16 * us + second);
  after.advance(16 * us + 2 * second);
  assert.equal(after.read(RTC + 80), 0x12345678);
  assert.equal(after.read(RTC), 1);
  after.write(APB1, 1 << 28);
  after.write(PWR, 256);
  after.write(BDCR, 1 << 16);
  assert.equal(after.read(RTC + 80), 0);
  assert.equal(after.read(RTC), 0);
});

test('F429 ADC1 · 通道 18 温度源和 VBAT/4、启动和采样时间、EOC 清除与 IRQ', () => {
  const { d, io, read, write, advance } = create();
  d.setAnalog(45, 3.2);
  write(ISER, 1 << 18);
  write(APB2, 256);
  write(ADC + 4, 32);
  write(ADC + 8, 1);
  write(ADC + 0x304, 1 << 23);
  write(ADC + 0x34, 18);
  const start = () => write(ADC + 8, (1 << 30) | 1);
  assert.throws(start, /稳定/);
  advance(10 * us);
  assert.throws(start, /采样/);
  write(ADC + 0x0c, 7 << 24);
  start();
  assert.equal(d.next, 10 * us + 492 * us / 8);
  advance(d.next - 1);
  assert.equal(read(ADC) & 2, 0);
  advance(d.next);
  assert.equal(io.takeIrq(), 18);
  assert.equal(d.snapshot()['ADC1.DR'], Math.round(4095 * 0.81 / 3.3));
  assert.equal(read(ADC) & 2, 2);
  io.complete(18);
  assert.equal(io.takeIrq(), 18);
  read(ADC + 0x4c);
  io.complete(18);
  assert.equal(io.takeIrq(), undefined);
  assert.equal(read(ADC) & 2, 0);
  write(ADC + 0x304, 3 << 22);
  start();
  advance(d.next);
  assert.equal(read(ADC + 0x4c), Math.round(4095 * 0.8 / 3.3));
  assert.equal(d.snapshot()['ADC1.conversions'], 2);
});

test('F429 · 未支持的外设配置不可默默通过，实例互相隔离', () => {
  const { write, read } = create();
  write(APB2, 272);
  write(APB1, 2);
  assert.throws(() => write(TIM3, 1 << 4), /未建模/);
  assert.throws(() => write(USART + 12, 1 << 15), /未建模/);
  assert.throws(() => write(ADC + 8, 1 << 8), /未建模/);
  assert.throws(() => read(ADC + 0x100), /尚未支持/);
  assert.throws(() => write(USART + 5, 0, 2), /宽度/);
  write(USART + 8, 139);
  const secondRun = create();
  secondRun.write(APB2, 16);
  assert.equal(secondRun.read(USART + 8), 0);
});

test('F429 ADC1 · 16 路实际端口、VDD 参考和启动瞬间的采样保持', () => {
  for (let ch=0;ch<16;ch++) {
    const { d, read, write, advance } = create();
    const io = [0,1,2,3,4,5,6,7,16,17,32,33,34,35,36,37][ch];
    write(AHB1, 7);
    write(PA + (io >> 4) * 0x400, 3 << (2 * (io & 15)));
    write(APB2, 256);
    write(ADC+8,1);
    write(ADC+0x34,ch);
    advance(4*us);
    write(ADC+8,(1<<30)|1);
    const input = (ch+1)/16;
    d.capturePins(new Map([[io, input]]), 3.2);
    d.capturePins(new Map([[io, 3.2]]), 3.2);
    advance(d.next);
    assert.equal(read(ADC+0x4c),Math.round(4095*input/3.2));
  }
});
