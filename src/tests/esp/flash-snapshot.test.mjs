// Build the isolated Wasm and NVS counter with bash tests/esp/build-flash-snapshot.sh.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { EspProcessor } from '../../kernel/esp/c3.ts';

const lab = name => new URL('../../lab/' + name, import.meta.url);

function runCounter(cpu, expected) {
  let log = '';
  for (let i = 0; i < 500 && !log.includes('count='); i++) {
    const flags = cpu.run(cpu.cycles() + 2_000_000);
    log += cpu.uart();
    assert.equal(flags & 16, 0, '处理器提前停止');
  }
  assert.equal(log.match(/count=(\d+)/)?.[1], String(expected));
}

for (const chip of ['C3', 'S3']) {
  const id = chip.toLowerCase();
  const rom = lab(`c3-core/${id}.rom`);
  const original = lab(`c3-core/${id}.wasm`);
  const core = lab(`esp-flash-core/${id}.wasm`);
  const bin = lab(`esp-flash-core/${id}-nvs.bin`);

  test(`ESP32-${chip} · 固件实际提交 NVS，整片快照可在新实例读回，原始镜像保持独立`, async t => {
    if (![core, rom, bin].every(existsSync)) return t.skip('缺少本地 ROM、快照内核或计数器固件');
    const [wasm, bootRom, image] = await Promise.all([core, rom, bin].map(file => readFile(file)));
    const pristine = Uint8Array.from(image);
    async function boot(bytes, count) {
      const cpu = await EspProcessor.boot(chip, wasm, bootRom, bytes);
      try {
        const before = cpu.flashSnapshot();
        assert.equal(before.length, 2 * 1024 * 1024);
        assert.deepEqual(before.subarray(0, bytes.length), Uint8Array.from(bytes));
        assert.ok(before.subarray(bytes.length).every(b => b === 0xFF));
        runCounter(cpu, count);
        const cycles = cpu.cycles();
        const after = cpu.flashSnapshot();
        assert.equal(cpu.cycles(), cycles);
        // This fixture's default ESP-IDF partition table puts NVS at 0x9000..0xEFFF.
        assert.deepEqual(after.subarray(0, 0x9000), before.subarray(0, 0x9000));
        assert.notDeepEqual(after.subarray(0x9000, 0xF000), before.subarray(0x9000, 0xF000));
        assert.deepEqual(after.subarray(0xF000), before.subarray(0xF000));
        const scratch = cpu.flashSnapshot();
        scratch.fill(0);
        assert.deepEqual(cpu.flashSnapshot(), after);
        return after;
      } finally {
        cpu.free();
        assert.equal(cpu.flashSnapshot(), undefined);
      }
    }
    const first = await boot(image, 1);
    await boot(first, 2);
    await boot(image, 1);
    assert.deepEqual(Uint8Array.from(image), pristine);
  });

  test(`ESP32-${chip} · 旧内核无快照接口时仍能启动并执行 NVS 写入`, async t => {
    if (![original, rom, bin].every(existsSync)) return t.skip('缺少本地原版内核、ROM 或计数器固件');
    const [wasm, bootRom, image] = await Promise.all([original, rom, bin].map(file => readFile(file)));
    const exports = WebAssembly.Module.exports(await WebAssembly.compile(wasm));
    if (exports.some(e => e.name === 'flash_image')) return t.skip('本地原版内核已替换为支持快照的版本');
    const cpu = await EspProcessor.boot(chip, wasm, bootRom, image);
    try {
      assert.equal(cpu.flashSnapshot(), undefined);
      runCounter(cpu, 1);
      assert.equal(cpu.flashSnapshot(), undefined);
    } finally {
      cpu.free();
    }
  });
}
