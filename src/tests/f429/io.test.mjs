import test from 'node:test';
import assert from 'node:assert/strict';
import { F429IO } from '../../kernel/stm32f4/io.ts';
import { RCC, PWR, ticksPerUs } from '../../kernel/stm32f4/clocks.ts';

const AHB1 = RCC + 0x30, APB2 = RCC + 0x44, PLL = RCC + 4, CFGR = RCC + 8;
const HSEON = 1 << 16, PLLON = 1 << 24;
const GPIOB = 0x40020400, EXTI = 0x40013c00, EXTICR = 0x40013808;
const ISER = 0xe000e100, ISPR = 0xe000e200, IPR = 0xe000e400, SYSTICK = 0xe000e010;
const pll = (m, n, p) => 0x24400000 | ((p / 2 - 1) << 16) | (n << 6) | m;

function request(io, n, p) {
  io.write(PLL, 4, pll(25, n, p));
  io.write(RCC, 4, io.read(RCC) | HSEON | PLLON);
  io.write(CFGR, 4, 2 | (5 << 10) | (4 << 13));
}

for (const [n, p, mhz] of [[240, 8, 30], [240, 6, 40], [360, 8, 45], [336, 4, 84], [336, 2, 168], [360, 2, 180]]) {
  test('F429 · HSE 到 PLL ' + mhz + ' MHz，先请求后切换，核对 TIMPRE', () => {
    const io = new F429IO();
    request(io, n, p);
    assert.equal(io.read(CFGR) & 15, 2);
    assert.equal(io.clocks.hclk, 16);
    io.advance(io.next);
    assert.equal(io.read(RCC) & (HSEON << 1), HSEON << 1);
    assert.equal(io.read(RCC) & (PLLON << 1), 0);
    assert.equal(io.read(CFGR) & 15, 2);
    io.advance(io.next);
    assert.equal(io.read(CFGR) & 15, 10);
    assert.equal(io.clocks.hclk, mhz);
    assert.equal(io.clocks.pclk1, mhz / 4);
    assert.equal(io.clocks.pclk2, mhz / 2);
    assert.equal(io.clocks.tim3, mhz / 2);
    io.write(RCC + 0x8c, 4, 1 << 24);
    assert.equal(io.clocks.tim3, mhz);
    io.write(RCC, 4, 1);
    assert.ok(io.read(RCC) & HSEON);
    assert.ok(io.read(RCC) & PLLON);
    assert.throws(() => io.write(PLL, 4, 0), /运行中/);
    io.write(CFGR, 4, 1);
    assert.equal(io.clocks.hclk, 25);
    io.write(CFGR, 4, 8 << 4);
    assert.equal(io.clocks.hclk, 8);
    io.write(RCC, 4, 1);
    assert.equal(io.read(RCC) & (PLLON | HSEON), 0);
  });
}

test('F429 · 外部晶振缺失不会切换成功，无效 PLL 或寄存器报错', () => {
  const absent = new F429IO(0);
  request(absent, 360, 8);
  absent.advance(72000000);
  assert.equal(absent.read(CFGR) & 15, 2);
  assert.equal(absent.read(RCC) & ((HSEON | PLLON) << 1), 0);
  assert.equal(absent.clocks.hclk, 16);
  assert.throws(() => absent.write(CFGR, 4, 3), /选择无效/);
  assert.throws(() => absent.read(RCC + 0x64), /未建模/);
  assert.throws(() => absent.read(GPIOB + 1, 2), /对齐/);
  const invalid = new F429IO();
  request(invalid, 511, 2);
  assert.throws(() => invalid.advance(100000), /PLL 参数/);
});

test('F429 · SysTick 跨源续计，读取与非侵入观察分开，分段结果一致', () => {
  function run(split) {
    const io = new F429IO();
    // 208 old HSI cycles in the first 13 µs, then 450 at 45 MHz.
    io.write(SYSTICK + 4, 4, 657);
    io.write(SYSTICK + 8, 4, 0);
    io.write(SYSTICK, 4, 7);
    request(io, 360, 8);
    if (split) for (let now = 1; now < 23 * ticksPerUs - 1; now += 17) io.advance(now);
    io.advance(23 * ticksPerUs - 1);
    assert.equal(io.read(SYSTICK + 8), 1);
    assert.equal(io.takeIrq(), undefined);
    assert.equal(io.next, 23 * ticksPerUs);
    io.advance(io.next);
    assert.equal(io.read(SYSTICK + 8), 0);
    assert.equal(io.snapshot()['SysTick.CTRL'], 0x10007);
    assert.equal(io.read(SYSTICK), 0x10007);
    assert.equal(io.read(SYSTICK), 7);
    assert.equal(io.takeIrq(), -1);
    io.complete(-1);
    io.write(SYSTICK, 4, 1);
    io.write(SYSTICK + 4, 4, 44);
    io.write(SYSTICK + 8, 4, 10);
    assert.equal(io.next, 31 * ticksPerUs);
    io.advance(io.next);
    assert.equal(io.takeIrq(), undefined);
    io.write(SYSTICK + 8, 4, 0);
    assert.equal(io.read(SYSTICK), 1);
    return io.snapshot();
  }
  assert.deepEqual(run(false), run(true));
});

test('F429 · 168 MHz 分段推进不丢时钟，运行中改写 LOAD 只影响下个周期', () => {
  const io = new F429IO();
  request(io, 336, 2);
  const start = 20 * ticksPerUs;
  io.advance(start);
  io.write(SYSTICK + 4, 4, 167999);
  io.write(SYSTICK, 4, 7);
  const deadline = start + 1000 * ticksPerUs;
  assert.equal(io.next, deadline);
  io.advance(start + ticksPerUs);
  io.write(SYSTICK + 4, 4, 83);
  for (let t = start + ticksPerUs; t < deadline; t += 257) io.advance(t);
  io.advance(deadline - 1);
  assert.equal(io.next, deadline);
  assert.equal(io.read(SYSTICK + 8), 1);
  io.advance(deadline);
  assert.equal(io.takeIrq(), -1);
  assert.equal(io.next, deadline + ticksPerUs / 2);
  io.complete(-1);
  io.advance(io.next);
  assert.equal(io.takeIrq(), -1);
});

test('F429 · GPIOB 复位、时钟门控、低半字节 BSRR 与开漏输入回读', () => {
  const io = new F429IO();
  io.write(GPIOB, 4, 5);
  assert.equal(io.read(GPIOB), 0);
  io.write(AHB1, 4, 2);
  assert.equal(io.read(GPIOB), 0x280);
  io.write(GPIOB, 1, 5);
  assert.equal(io.read(GPIOB), 0x205);
  io.write(GPIOB + 24, 2, 3);
  io.write(GPIOB + 26, 2, 2);
  assert.equal(io.read(GPIOB + 20), 1);
  assert.equal(io.pad(16).high, true);
  assert.equal(io.pad(17).low, true);
  io.write(GPIOB + 4, 2, 1);
  io.write(GPIOB + 12, 1, 1);
  assert.deepEqual(io.pad(16), { high: false, low: false, pullUp: true, pullDown: false });
  assert.deepEqual(io.pinConfiguration(16), {mode:'output', type:'open-drain'});
  io.receive(new Map([[16, false], [17, true]]));
  assert.equal(io.read(GPIOB + 16), 2);
  assert.equal(io.read(GPIOB + 20), 1);
  io.write(GPIOB, 1, 8);
  io.write(GPIOB + 32, 1, 0x20);
  io.alternate = (pin, af) => pin === 17 && af === 2;
  assert.equal(io.af(17, 2), true);
  assert.deepEqual(io.pinConfiguration(17), {mode:'alternate', function:'AF2', type:'push-pull'});
  assert.equal(io.pad(17).high, true);
  io.write(RCC + 0x10, 4, 2);
  io.write(GPIOB, 4, 5);
  io.write(RCC + 0x10, 4, 0);
  assert.equal(io.read(GPIOB), 0x280);
  assert.equal(io.read(GPIOB + 20), 0);
});

test('F429 · PH2 上升沿与端口映射，PR 写一清除，中断返回未清除则再次挂起', () => {
  const io = new F429IO();
  const key = value => io.receive(new Map([[114, value]]));
  key(true);
  io.write(EXTICR, 4, 0x700);
  io.write(APB2, 4, 1 << 14);
  assert.equal(io.read(EXTICR), 0);
  io.write(EXTICR, 4, 0x100); // wrong source PB2
  io.write(EXTI, 4, 4);
  io.write(EXTI + 8, 4, 4);
  io.write(ISER, 4, 256);
  key(false); key(true);
  assert.equal(io.takeIrq(), undefined);
  io.write(EXTICR, 4, 0x700);
  key(false);
  assert.equal(io.takeIrq(), undefined);
  key(true);
  assert.equal(io.read(EXTI + 20), 4);
  assert.equal(io.takeIrq(), 8);
  io.complete(8);
  assert.equal(io.takeIrq(), 8);
  io.write(EXTI + 20, 4, 1);
  assert.equal(io.read(EXTI + 20), 4);
  io.write(EXTI + 20, 4, 4);
  io.complete(8);
  assert.equal(io.takeIrq(), undefined);
  assert.equal(io.read(EXTI + 20), 0);
});

test('F429 · EXTI 下降沿共用 IRQ23，软件触发 IRQ40，两个分组独立清除', () => {
  const io = new F429IO();
  const a7 = high => io.receive(new Map([[7, high]]));
  io.write(EXTI, 4, (1 << 7) | (1 << 8) | (1 << 13));
  io.write(EXTI + 12, 4, 1 << 7);
  io.write(ISER, 4, 1 << 23);
  io.write(ISER + 4, 4, 1 << 8);
  a7(true);
  assert.equal(io.takeIrq(), undefined);
  a7(false);
  io.write(EXTI + 16, 4, (1 << 8) | (1 << 13));
  assert.equal(io.takeIrq(), 23);
  io.write(EXTI + 20, 4, 1 << 7);
  io.complete(23);
  assert.equal(io.takeIrq(), 23);
  io.write(EXTI + 20, 4, 1 << 8);
  assert.equal(io.read(EXTI + 16), 1 << 13);
  io.complete(23);
  assert.equal(io.takeIrq(), 40);
  io.write(EXTI + 20, 4, 1 << 13);
  io.complete(40);
  assert.equal(io.takeIrq(), undefined);
});

test('F429 · NVIC 软件挂起、屏蔽与优先级分组，只有抢占级更高才可嵌套', () => {
  const io = new F429IO();
  io.write(0xe000ed0c, 4, 0x05fa0500);
  io.write(ISPR, 4, 1 << 8);
  assert.equal(io.takeIrq(), undefined);
  io.write(ISER, 4, (1 << 8) | (1 << 9));
  io.write(ISER + 4, 4, 1 << 5);
  io.write(IPR + 8, 1, 0x9f);
  io.write(IPR + 9, 1, 0x80);
  io.write(IPR + 37, 1, 0x70);
  assert.equal(io.read(IPR + 8, 1), 0x90);
  assert.equal(io.takeIrq(), 8);
  io.pend(9);
  assert.equal(io.takeIrq(), undefined);
  io.pend(37);
  assert.equal(io.takeIrq(), 37);
  assert.equal(io.read(0xe000e304), 1 << 5);
  io.complete(37);
  io.complete(8);
  assert.equal(io.takeIrq(), 9);
  io.complete(9);
  io.write(ISER + 128, 4, 256);
  assert.equal(io.read(ISER), 512);
});

test('F429 · 备份域保护、LSE/LSI 就绪、看门狗复位原因及清除', () => {
  const io = new F429IO();
  io.write(RCC + 0x70, 4, 0x8101);
  assert.equal(io.clocks.bdcr, 0);
  io.write(RCC + 0x40, 4, 1 << 28);
  io.write(PWR, 4, 256);
  io.write(RCC + 0x70, 4, 0x8101);
  io.clocks.startWatchdog();
  io.advance(io.next);
  assert.equal(io.clocks.lsiReady, true);
  assert.equal(io.clocks.lseReady, false);
  io.advance(io.next);
  assert.equal(io.clocks.lseReady, true);
  const next = new F429IO();
  next.clocks.watchdogReset(io.clocks);
  assert.equal(next.clocks.bdcr, 0x8103);
  assert.ok(next.clocks.csr & (1 << 29));
  next.write(RCC + 0x74, 4, 1 << 24);
  assert.equal(next.clocks.csr, 0);
});

test('F407 允许 168 MHz，拒绝 F429 才允许的 180 MHz', () => {
  const io = new F429IO(25, 168);
  request(io, 336, 2);
  io.advance(io.next);
  io.advance(io.next);
  assert.equal(io.clocks.hclk, 168);
  const invalid = new F429IO(25, 168);
  request(invalid, 360, 2);
  invalid.advance(invalid.next);
  assert.throws(() => invalid.advance(invalid.next), /168 MHz/);
});
