// CPU-only probes use a stub VTOR and a recording bus. No device model is loaded.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, openSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const lab = join(root, 'lab/stm32-f4');
const FLASH = 0x08000000, TOP = 0x20030000, VTOR = 0xe000ed08;
const wasm = new WebAssembly.Module(readFileSync(join(lab, 'stm32f429.wasm')));

function compile(sources) {
    const dir = mkdtempSync(join(lab, 'cpu/test-'));
    const local = join(root, 'lab/stm32-f1/cross/usr/bin/arm-none-eabi-');
    const arm = process.env.CROSS_COMPILE || (existsSync(local + 'gcc') ? local : 'arm-none-eabi-');
    const elf = join(dir, 'test.elf'), bin = join(dir, 'test.bin');
    try {
        execFileSync(arm + 'gcc', ['-mcpu=cortex-m4', '-mthumb', '-mfloat-abi=soft',
            '-Os', '-ffreestanding', '-nostdlib', '-Wl,--build-id=none,--defsym=ram_bytes=196608',
            '-Texperiments/stm32-families/flash.ld', ...sources, '-o', elf], { cwd: root, stdio: 'inherit' });
        execFileSync(arm + 'objcopy', ['-O', 'binary', elf, bin], { stdio: 'inherit' });
        const table = join(dir, 'symbols.txt');
        const out = openSync(table, 'w');
        try {
            execFileSync(arm + 'nm', ['--defined-only', elf], { stdio: ['ignore', out, 'inherit'] });
        } finally {
            closeSync(out);
        }
        const nm = readFileSync(table, 'utf8');
        const labels = Object.fromEntries([...nm.matchAll(/^([a-f0-9]+) \w (\w+)$/gm)]
            .map(([, addr, label]) => [label, parseInt(addr, 16)]));
        return { image: readFileSync(bin), labels };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

const probe = compile(['tests/f429/cpu.S']);
const { labels } = probe;
function machine(start = 'reset', vtor = FLASH) {
    const calls = [];
    const bus = {
        read(a, n, retired) {
            calls.push(['read', a >>> 0, n]);
            if ((a >>> 0) !== VTOR) calls.at(-1).push(retired);
            return (a >>> 0) === VTOR ? vtor : 0x1234;
        },
        write(a, n, v) { calls.push(['write', a >>> 0, n, v >>> 0]); },
    };
    const cpu = new WebAssembly.Instance(wasm, { bus }).exports;
    function boot(data) {
        new Uint8Array(cpu.memory.buffer, cpu.buffer(), data.length).set(data);
        cpu.boot(data.length);
    }
    if (typeof start === 'string') {
        assert.ok(labels[start], 'unknown symbol ' + start);
        const data = Buffer.from(probe.image);
        data.writeUInt32LE(labels[start] | 1, 4);
        boot(data);
    } else boot(start);
    function word(addr) {
        const bytes = Array.from({ length: 4 }, (_, i) => cpu.peek(addr + i));
        assert.ok(bytes.every(x => x >= 0));
        return Buffer.from(bytes).readUInt32LE();
    }
    return { cpu, boot, calls, word, r: i => cpu.reg(i) >>> 0 };
}

test('SVC #22 takes vector 11, preserves the frame and returns to a privileged thread', () => {
    const { cpu, r, word, calls } = machine();
    assert.equal(cpu.fault_code(), 0);
    assert.equal(cpu.run(1), 1);
    assert.equal(cpu.pc(), labels.reset + 2);
    assert.equal(cpu.run(7), 7);
    assert.equal(r(15), labels.before_svc);
    assert.deepEqual([r(1), r(2), r(17), r(20)], [1, 0, 1, 0]); // MSR/CPSID denied
    const psr = r(16);
    assert.equal(cpu.run(200), 1);
    assert.equal(cpu.pc(), labels.supervisor);
    assert.deepEqual(calls, [['read', VTOR, 4]]);
    assert.deepEqual([r(13), r(14), r(16) & 511, cpu.exception()], [TOP - 32, 0xfffffff9, 11, 11]);
    assert.deepEqual([word(TOP - 28), word(TOP - 8), word(TOP - 4)], [1, labels.after_svc, psr]);
    assert.equal(cpu.run(200), 5);
    assert.deepEqual([r(6), r(13), r(15), r(16), r(17), cpu.exception()], [11, TOP, labels.after_svc, psr, 0, 0]);
    assert.equal(cpu.run(200), 2);
    assert.deepEqual([r(3), r(15), cpu.sleeping(), cpu.run(1)], [0, labels.forever, 1, 0]);
});

test('PSP frame pads to eight bytes, handler uses MSP, EXC_RETURN FD restores PSP', () => {
    const { cpu, r, word } = machine('use_psp');
    assert.equal(cpu.run(200), 6);
    assert.deepEqual([r(13), r(14), r(17), r(18), r(19)], [TOP, 0xfffffffd, 1, TOP, 0x2001ffe0]);
    assert.equal(word(r(19) + 28) & 512, 512);
    assert.equal(cpu.run(200), 5);
    assert.deepEqual([r(13), r(15), r(17), r(18), r(19)], [0x20020004, labels.psp_return, 2, TOP, 0x20020004]);
});

test('M4 SMLAD executes signed lanes, WFI wakes, nested IRQ returns to SysTick then thread', () => {
    const { cpu, r, word } = machine('dsp');
    assert.equal(cpu.run(200), 5);
    assert.equal(r(3), 10 + (-2 * 4) + (3 * 5));
    assert.equal(cpu.sleeping(), 1);
    cpu.enter(-1);
    assert.deepEqual([cpu.sleeping(), cpu.exception(), r(13), r(15)], [0, 15, TOP - 32, labels.tick]);
    cpu.enter(0);
    assert.deepEqual([cpu.exception(), r(13), r(14), r(15)], [16, TOP - 64, 0xfffffff1, labels.irq0]);
    assert.equal(word(TOP - 36) & 511, 15);
    assert.equal(cpu.run(100), 2);
    assert.deepEqual([cpu.exception(), r(14), r(15), r(16) & 511], [15, 0xfffffff9, labels.tick, 15]);
    assert.equal(cpu.run(100), 2);
    assert.deepEqual([cpu.exception(), r(4), r(5), r(13)], [0, 1, 1, TOP]);
});

test('privileged mask transitions yield and debug reads cannot trigger bus calls', () => {
    const { cpu, r, calls } = machine('primask');
    assert.equal(cpu.run(50), 1);
    assert.deepEqual([cpu.exception(), r(20)], [1 << 16, 1]);
    assert.equal(cpu.run(50), 2);
    assert.deepEqual([cpu.exception(), r(0)], [0, 1]);
    for (const addr of [FLASH, 0x10000000, TOP, 0x40020414, VTOR]) assert.equal(cpu.peek(addr), -1);
    assert.equal(cpu.peek(TOP - 1), 0);
    assert.deepEqual(calls, []);
});

test('bus calls preserve access width and return after the current instruction', () => {
    const { cpu, r, calls } = machine('mmio');
    assert.equal(cpu.run(100), 2);
    assert.equal(r(0), 0x1234);
    assert.equal(cpu.run(100), 1);
    assert.deepEqual(calls, [['read', 0x40020414, 2, 1], ['write', 0x40020414, 1, 0x34]]);
});

test('reject truncated Thumb-2, invalid SP/PC and images larger than 1 MiB', () => {
    const { cpu, boot } = machine();
    for (const [sp, pc] of [[0x10010000, FLASH + 9], [TOP + 8, FLASH + 9], [TOP, FLASH + 8],
                             [TOP, FLASH - 1], [TOP, FLASH + 11]]) {
        const image = Buffer.alloc(10);
        image.writeUInt32LE(sp);
        image.writeUInt32LE(pc, 4);
        image.writeUInt16LE(0xe7fe, 8);
        boot(image);
        assert.equal(cpu.fault_code(), 1);
    }
    const truncated = Buffer.alloc(10);
    truncated.writeUInt32LE(TOP);
    truncated.writeUInt32LE(FLASH + 9, 4);
    truncated.writeUInt16LE(0xf000, 8);
    boot(truncated);
    assert.equal(cpu.fault_code(), 1);
    cpu.boot(1024 * 1024 + 1);
    assert.equal(cpu.fault_code(), 1);
    const full = Buffer.alloc(1024 * 1024);
    full.writeUInt32LE(TOP);
    full.writeUInt32LE(FLASH + full.length - 1, 4);
    full.writeUInt16LE(0xe7fe, full.length - 2);
    boot(full);
    assert.equal(cpu.run(10), 10);
    full.writeUInt16LE(0xbf00, full.length - 2);
    boot(full);
    assert.equal(cpu.run(1), -1);
    assert.deepEqual([cpu.fault_code(), cpu.fault_addr()], [2, FLASH + full.length]);
});

test('a bad vector, short stack or corrupt saved T bit never returns successfully', () => {
    for (const [pos, value, code] of [[44, labels.supervisor, 4], [44, FLASH + 0xfffff, 4],
                                      [0, 0x20000018, 5], [44, labels.bad_return | 1, 5]]) {
        const image = Buffer.from(probe.image);
        image.writeUInt32LE(value, pos);
        const { cpu } = machine(image);
        if (value === (labels.bad_return | 1)) assert.equal(cpu.run(100), 9);
        assert.equal(cpu.run(100), -1);
        assert.equal(cpu.fault_code(), code);
    }
    for (const vtor of [0, FLASH + 4, FLASH + 512]) {
        const { cpu } = machine('reset', vtor);
        cpu.enter(-1);
        assert.equal(cpu.fault_code(), 4);
    }
});

test('unsupported accesses and instruction faults latch until boot', () => {
    for (const [symbol, code, addr] of [['ccm', 3, 0x10000000], ['scs', 3, VTOR], ['flash_store', 3, FLASH],
                                      ['bad_fetch', 2, 0x20000000], ['undefined_op', 6, labels.undefined_op]]) {
        const { cpu, calls, boot } = machine(symbol);
        assert.equal(cpu.run(100), -1, symbol);
        assert.deepEqual([cpu.fault_code(), cpu.fault_addr() >>> 0], [code, addr], symbol);
        assert.deepEqual(calls, []);
        assert.equal(cpu.run(1), -1);
        boot(probe.image);
        assert.equal(cpu.run(1), 1);
    }
});

test('F429 host exposes live ICSR for SVC byte/halfword/word reads and nested hardware IRQs', async () => {
    const { F429 } = await import('../../kernel/stm32f4/chip.ts');
    function run(start, vectors) {
        const image = Buffer.from(probe.image);
        image.writeUInt32LE(labels[start] | 1, 4);
        for (const [n, handler] of Object.entries(vectors))
            image.writeUInt32LE(labels[handler] | 1, Number(n) * 4);
        const chip = new F429(wasm, image);
        const states = [], accesses = [];
        for (let i = 0; i < 40; i++) {
            chip.run(chip.debug.nextInstruction());
            const regs = chip.debug.registers();
            assert.equal(chip.debug.pc(), regs.PC);
            const trace = chip.debug.accesses();
            if (trace.length) {
                accesses.push(...trace);
                const again = chip.debug.accesses();
                again[0].value = 0xdeadbeef;
                assert.deepEqual(chip.debug.accesses(), trace);
            }
            assert.equal(regs['SCB.ICSR'] & 511, regs.IPSR);
            assert.equal(regs.xPSR & 511, regs.IPSR);
            if (states.at(-1) !== regs.IPSR) states.push(regs.IPSR);
        }
        return { regs: chip.debug.registers(), states, accesses };
    }
    const svc = run('inspect_svc', { 11: 'read_svc' });
    assert.deepEqual(svc.states, [11, 0]);
    assert.deepEqual([5, 6, 7, 8, 9].map(n => svc.regs['R' + n]), [11, 8, 0x80b, 0x80b, 0]);
    assert.deepEqual(svc.accesses.map(op => [op.kind, op.address, op.bytes, op.value]), [
        ['read', 0xe000ed04, 1, 11], ['read', 0xe000ed05, 1, 8], ['read', 0xe000ed04, 2, 0x80b],
        ['read', 0xe000ed04, 4, 0x80b], ['read', 0xe000ed06, 2, 0], ['read', VTOR, 4, FLASH],
    ]);
    const irq = run('nested', { 15: 'outer', 16: 'inner' });
    assert.deepEqual(irq.states, [0, 15, 16, 15, 0]);
    assert.deepEqual([5, 6, 7].map(n => irq.regs['R' + n]), [0x80f, 0x80f, 0x10]);
    assert.ok(irq.accesses.every(op => op.address !== VTOR));
    assert.deepEqual(irq.accesses[1], { kind: 'write', address: 0xe000ed23, bytes: 1, value: 0xf0 });
});
