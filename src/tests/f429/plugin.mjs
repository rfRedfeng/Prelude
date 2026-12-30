import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute } from 'node:path';
import { test } from 'node:test';

const candidate = process.env.COSIM_EEXT;
assert.ok(candidate && isAbsolute(candidate), 'COSIM_EEXT 应为 F429 候选包的绝对路径');
const JSZip = createRequire(new URL('../../extension/package.json', import.meta.url))('jszip');
const zip = await JSZip.loadAsync(await readFile(candidate), { checkCRC32: true });
const sha256 = data => createHash('sha256').update(data).digest('hex');

test('F429 联测包内含课程引擎、176 脚器件和对应许可', async () => {
    const bundle = await zip.file('dist/index.js').async('string');
    for (const token of ['st.stm32f429igt6.lqfp176.v1', 'stm32f4.course', 'stm32f429.wasm'])
        assert.ok(bundle.includes(token), token);
    assert.equal(sha256(await zip.file('dist/STM32F429-LICENSE').async('nodebuffer')),
        'c8083e4da584b3b47dcccee6f07af76bdcac9b355cf356190abb7c9654519397');
    const notice = await zip.file('dist/STM32F429-NOTICE.txt').async('string');
    assert.match(notice, /1ac029b74482a3dd74ccddd6b42fd2a18dc96741 \(MIT\)/);
});

test('F429 调试操作由原主控固件面板发往插件私有总线', async () => {
    const panel = await zip.file('iframe/firmware.html').async('string');
    const bundle = await zip.file('dist/index.js').async('string');
    assert.doesNotMatch(bundle, /courseDemo|courseMode|courseSave|courseSensor/);
    assert.doesNotMatch(panel, /debugPoints|id="(?:examples|choose|circuitSummary|exampleInfo)"/);
    assert.match(panel, /id="local"/);
    for (const action of ['debugStart', 'instruction', 'debugMemory', 'runToPC', 'debugStop']) {
        assert.ok(panel.includes(action), action);
        assert.ok(bundle.includes(action), action);
    }
    assert.match(panel, /prelude-control-v1/);
    assert.match(panel, /prelude-telemetry-v1/);
    assert.doesNotMatch(panel, /innerHTML|https?:/);
    assert.deepEqual(Object.keys(zip.files).filter(name => /(?:lesson|f429|debug)\.html$/i.test(name)), []);
});

test('F429 仅携带三总线工程固件，检查主 SRAM 栈顶和 Thumb 入口', async () => {
    const demos = ['dist/f429-bus-display.bin'];
    assert.deepEqual(Object.keys(zip.files).filter(name => /^dist\/f429-/.test(name)).sort(), demos);
    for (const name of demos) {
        const image = await zip.file(name).async('nodebuffer');
        const stack = image.readUInt32LE(), pc = image.readUInt32LE(4);
        assert.ok(stack > 0x20000000 && stack <= 0x20030000 && !(stack & 7), name);
        assert.ok((pc & 1) && pc >= 0x08000009 && pc < 0x08000000 + image.length, name);
    }
});

test('由候选 EEXT 直接加载 Wasm 并执行 SVC #22 和 EXC_RETURN', async () => {
    const bytes = await zip.file('dist/stm32f429.wasm').async('nodebuffer');
    assert.equal(sha256(bytes), '78181fcdf81c416ed6433bb80533be3faaf75b619bad4d45c884f422a4256d6d');
    const bus = {
        read(addr, width) {
            assert.deepEqual([addr >>> 0, width], [0xe000ed08, 4]);
            return 0x08000000;
        },
        write() { assert.fail('SVC 不应向外设写入'); },
    };
    const { instance: { exports: cpu } } = await WebAssembly.instantiate(bytes, { bus });
    const image = Buffer.alloc(54);
    image.writeUInt32LE(0x20030000);
    image.writeUInt32LE(0x08000031, 4);
    image.writeUInt32LE(0x08000035, 11 * 4);
    image.writeUInt16LE(0xdf16, 48); // svc #22
    image.writeUInt16LE(0xe7fe, 50); // b .
    image.writeUInt16LE(0x4770, 52); // bx lr
    new Uint8Array(cpu.memory.buffer, cpu.buffer(), image.length).set(image);
    cpu.boot(image.length);
    assert.deepEqual([cpu.run(5), cpu.reg(16) & 511, cpu.pc()], [1, 11, 0x08000034]);
    assert.deepEqual([cpu.run(5), cpu.reg(16) & 511, cpu.pc()], [1, 0, 0x08000032]);
});
