// Standalone experiment. Importing this file never changes the production registry.
import { event } from '../../kernel/port.ts';

const targetId = 'mcs51.gpio12t';
const engineId = 'emu8051.wasm.gpio';
export const profile = 'experiment.mcs51.gpio.v1';
const io = Array.from({ length: 32 }, (_, i) => ['P' + (i >> 3) + '.' + (i & 7), i]);

// Strict subset common to non-banked HEX and IHX. SDCC may emit records out of order.
export function parseHex(bytes) {
  const lines = new TextDecoder('utf-8', { fatal: true }).decode(bytes).split(/\r?\n/);
  const rom = new Uint8Array(65536).fill(0xff);
  const written = new Uint8Array(rom.length);
  let end = false;
  for (const [index, line] of lines.entries()) {
    if (!line) continue;
    const fail = message => { throw Error('Intel HEX 第 ' + (index + 1) + ' 行 · ' + message); };
    if (end || line.length > 521 || !/^:([a-fA-F0-9]{2}){5,}$/.test(line)) fail('记录格式错误');
    const row = line.slice(1).match(/../g).map(x => Number.parseInt(x, 16));
    const [size, hi, lo, type] = row;
    const start = (hi << 8) | lo;
    if (row.length !== size + 5 || (row.reduce((a, b) => a + b, 0) & 255)) fail('长度或校验和错误');
    if (type === 1 && !size && !start) { end = true; continue; }
    if (type !== 0 || !size) fail('仅支持数据和文件结束记录');
    if (start + size > rom.length) fail('超出 64 KiB');
    for (let i = 0; i < size; i++) {
      if (written[start + i]) fail('地址重叠');
      written[start + i] = 1;
      rom[start + i] = row[4 + i];
    }
  }
  if (!end || !written[0]) throw Error('Intel HEX 缺少结束记录或复位入口');
  return { rom, written };
}

async function boot(target, bytes, asset) {
  if (target !== targetId) throw Error('固件目标不符');
  const { instance } = await WebAssembly.instantiate(await asset('cpu.wasm'), {});
  let cpu = instance.exports;
  const offset = cpu.init();
  const { rom, written } = parseHex(bytes);
  new Uint8Array(cpu.memory.buffer, offset, rom.length).set(rom);
  new Uint8Array(cpu.memory.buffer, cpu.programmed(), written.length).set(written);
  let latch = cpu.latches(), now = 0, levels = 0;
  return {
    cycles: () => now, cycles_per_us: () => 1, uart: () => '',
    pad(pin) {
      const low = !(latch & (1 << pin));
      return { high: false, low, pullUp: !low && pin >= 8, pullDown: false };
    },
    receive(solved) {
      // Disconnected P1-P3 pins still read their internal pullup when released.
      levels = latch & 0xffffff00;
      for (const [pin, high] of solved)
        levels = high ? levels | (1 << pin) : levels & ~(1 << pin);
    },
    run(until) {
      if (!cpu || !Number.isSafeInteger(until) || until < now) throw Error('处理器已释放或时钟非法');
      if (until === now) return 0;
      const count = cpu.advance(levels, Math.min(4096, until - now));
      if (!count) throw Error('8051 执行异常或不支持的外设 · ' + cpu.error_code());
      now += count;
      const before = latch;
      latch = cpu.latches();
      return before === latch ? 0 : event.pads;
    },
    free() { cpu = undefined; },
  };
}

export function install8051(models) {
  models.installProcessor({
    device: {
      id: profile, version: 1, category: 'mcu', driver: 'experiment.mcs51.pins',
      match: { manufacturer: 'Virtual', mpn: 'MCS51 GPIO 12T', footprint: 'virtual' },
      pins: ['VDD', 'GND', ...io.map(([role]) => role)].map((role, i) =>
        ({ role, number: String(i + 1), label: role })),
      bus: { kind: 'pins' }, inputs: [],
    },
    target: {
      id: targetId, engine: engineId, label: 'MCS-51 GPIO', architecture: '8051',
      terminals: new Map(io), power: [1], ground: [2], extensions: ['.hex', '.ihx'],
      hint: '非分段 Intel HEX，64 KiB 代码地址空间', limit: 1024 * 1024, inspect: parseHex,
    },
    backend: {
      api: 1, timing: 'functional', assets: ['cpu.wasm'],
      capabilities: ['gpio.input', 'gpio.open-drain', 'gpio.quasi-bidirectional'],
      limitations: ['12 MHz，12T，功能计时', '未适配 XRAM、串口、计数器或中断'],
      engine: { id: engineId, supports: id => id === targetId, boot },
    },
  });
}
