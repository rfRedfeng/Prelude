import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { checkImage } from '../../kernel/ESP/c3-image.ts';
import { assembleEsp } from '../../kernel/ESP/flash-import.ts';

// Synthetic ESP images keep all selection and rejection tests runnable
// without a toolchain or access to any local firmware.
function image(name, magic, chip = 5) {
  const bytes = new Uint8Array(128);
  const view = new DataView(bytes.buffer);
  bytes.set([0xE9, 1]);
  view.setUint16(12, chip, true);
  view.setUint32(28, 80, true);
  view.setUint32(32, magic, true);
  bytes[127] = bytes.subarray(32, 112).reduce((a, b) => a ^ b, 0xEF);
  return { name, bytes };
}

function table(rows = [[1, 0x9000, 0x1000], [0, 0x10000, 0x10000]]) {
  const bytes = new Uint8Array(0xC00).fill(0xFF);
  const view = new DataView(bytes.buffer);
  rows.forEach(([type, offset, size], index) => {
    const row = index * 32;
    view.setUint16(row, 0x50AA, true);
    bytes[row + 2] = type;
    view.setUint32(row + 4, offset, true);
    view.setUint32(row + 8, size, true);
  });
  return { name: 'q.bin', bytes };
}
function list(files, props = {}) {
  return { name: 'flasher_args.json', bytes: new TextEncoder().encode(JSON.stringify({ flash_files: files, ...props })) };
}
const boot = image('a.bin', 0x50);
const app = image('b.bin', 0xABCD5432);
const assemble = (...files) => assembleEsp('C3', files);

test('三件套按内容识别，文件可改名、可乱序，应用偏移由分区表给出', () => {
  const part = table([[0, 0x20000, 0x40000]]);
  const { bytes, name, summary } = assemble(app, boot, part);
  assert.equal(name, app.name);
  assert.match(summary, /引导程序.*0x8000.*0x20000/);
  assert.deepEqual(bytes.subarray(0, boot.bytes.length), boot.bytes);
  assert.deepEqual(bytes.subarray(0x8000, 0x8000 + part.bytes.length), part.bytes);
  assert.deepEqual(bytes.subarray(0x20000), app.bytes);
  assert.ok(bytes.subarray(0x9000, 0x20000).every(byte => byte === 0xFF));
  const merged = { name: 'built.bin', bytes };
  assert.deepEqual(assemble(merged), merged);
});

test('单选 RAM 启动镜像保留原内容，单独的应用、引导程序和分区表明确提示缺件', () => {
  const ram = image('clock.bin', 0x600000B7);
  assert.deepEqual(assemble(ram), ram);
  assert.throws(() => assemble(), /build/);
  assert.throws(() => assemble(boot), /引导程序.*分区表.*应用/);
  assert.throws(() => assemble(app), /应用程序.*引导程序.*分区表.*合并/);
  assert.throws(() => assemble(table()), /分区表.*引导程序.*应用/);
  assert.throws(() => assemble(boot, app), /缺少分区表/);
  assert.throws(() => assemble(app, table()), /缺少引导程序/);
  assert.throws(() => assemble(boot, table()), /缺少应用程序/);
  assert.throws(() => assemble(boot, app, app, table()), /多个同类/);
  assert.throws(() => assemble(boot, app, table(), { name: 'nvs.bin', bytes: Uint8Array.of(2) }), /附加文件/);
});

test('烧录清单处理自定义表位置、OTA 多应用槽和附加数据，未列明地址时拒绝猜测', () => {
  const ota = { name: 'ota_data_initial.bin', bytes: new Uint8Array(8192).fill(0xFF) };
  const part = table([[1, 0xC000, 0x2000], [0, 0x10000, 0x10000], [0, 0x20000, 0x10000]]);
  assert.throws(() => assemble(boot, app, part), /多个应用分区/);
  const files = { '0x0': 'bootloader/a.bin', '0xb000': 'partition_table/q.bin', '0xc000': ota.name, '0x20000': app.name };
  const manifest = list(files, { app: { file: app.name, offset: '0x20000' } });
  const { name, bytes, summary } = assemble(manifest, app, boot, part, ota);
  assert.equal(name, app.name);
  assert.deepEqual(bytes.subarray(0xB000, 0xBC00), part.bytes);
  assert.equal(bytes[0x10000], 0xFF);
  assert.deepEqual(bytes.subarray(0x20000), app.bytes);
  assert.match(summary, /0xB000.*0x20000.*1 个文件/);
  checkImage(bytes, 'C3');
  assert.throws(() => assemble(manifest, app, boot, part), /缺少.*ota_data_initial.bin/);
  assert.throws(() => assemble(list({ ...files, '0xc000': app.name, '0x20000': ota.name }), app, boot, part, ota), /应用程序/);
  assert.throws(() => assemble(list({ ...files, '0xd000': 'bad.bin' }), app, boot, part, ota, { ...ota, name: 'bad.bin' }), /重叠/);
  assert.throws(() => assemble(list({ ...files, '0xffffff': 'bad.bin' }), app, boot, part, ota, { ...ota, name: 'bad.bin' }), /16 MiB/);
});

test('跨芯片、截断、重叠以及不匹配的分区均在导入前拒绝', () => {
  const manifest = list({ '0x0': boot.name, '0x8000': 'q.bin', '0x10000': app.name });
  assert.throws(() => assembleEsp('S3', [boot, app, table()]), /不匹配/);
  assert.throws(() => assemble(boot, image('x.bin', 0xABCD5432, 9), table()), /不匹配/);
  assert.throws(() => assemble(boot, app, { ...table(), bytes: table().bytes.subarray(0, 100) }), /截断/);
  assert.throws(() => assemble(boot, app, table([[0, 0x11000, 4096]])), /未对齐/);
  assert.throws(() => assemble(boot, app, table([[1, 0x9000, 0x8000], [0, 0x10000, 4096]])), /重叠/);
  assert.throws(() => assemble(boot, app, table([[0, 0xFF0000, 0x20000]])), /Flash/);
  assert.throws(() => assemble(boot, app, table([[0, 0x10000, 16]])), /大小/);
  assert.throws(() => assemble(manifest, boot, app, table([[0, 0x20000, 0x10000]])), /不符/);
  assert.throws(() => assemble(boot, { ...app, bytes: app.bytes.subarray(0, 52) }, table()), /不完整/);
  const bad = app.bytes.slice();
  bad[48] ^= 1;
  assert.throws(() => assemble(boot, { ...app, bytes: bad }, table()), /校验/);
});

test('清单含应用之后的数据分区时，不允许填充空洞掩盖应用截断', () => {
  const part = table([[0, 0x10000, 0x10000], [1, 0x20000, 0x1000]]);
  const manifest = list({ '0x0': boot.name, '0x8000': part.name, '0x10000': app.name, '0x20000': 'data.bin' });
  const data = { name: 'data.bin', bytes: Uint8Array.of(1, 2, 3) };
  const truncated = image(app.name, 0xABCD5432);
  truncated.bytes[23] = 1;
  assert.throws(() => assemble(manifest, boot, truncated, part, data), /截断/);
  assert.deepEqual(assemble(manifest, boot, app, part, data).bytes.subarray(0x20000), data.bytes);
});

test('现有 C3 双屏和 S3 温控编译目录均可逐字节还原原合并镜像', t => {
  for (const [chip, path, merged, application] of [
    ['C3', 'release15/display/typing', 'cat-typing-c3.bin', 'cat_displays.bin'],
    ['S3', 'thermal-s3', 'temperature-led-s3.bin', 'temperature_led.bin'],
  ]) {
    const root = new URL('../../lab/' + path + '/', import.meta.url);
    const ref = new URL(merged, root);
    const parts = ['bootloader/bootloader.bin', 'partition_table/partition-table.bin', application];
    const names = ['flasher_args.json', 'flash_args', ...parts];
    const pathOf = name => new URL('build/' + name, root);
    if (!existsSync(ref) || !names.every(name => existsSync(pathOf(name)))) return t.skip('缺少本地编译产物');
    const [json, args, ...binaries] = names.map(name => ({ name, bytes: readFileSync(pathOf(name)) }));
    const expected = new Uint8Array(readFileSync(ref));
    for (const files of [binaries, [json, ...binaries], [args, ...binaries]]) {
      const result = assembleEsp(chip, files);
      assert.equal(result.name, application);
      assert.deepEqual(result.bytes, expected);
    }
    assert.throws(() => assembleEsp(chip, [{ ...binaries[0], name: 'test.bin' }]), /引导程序.*分区表/);
  }
});
