import assert from 'node:assert/strict';
import test from 'node:test';
import { espPackage, writeEspFlash } from '../../kernel/ESP/index.ts';

// Tiny synthetic flash layouts exercise address handling without a compiler.
function image(offset, magic, payload = 80, chip = 5) {
  const bytes = new Uint8Array((32 + payload | 15) + 1);
  const view = new DataView(bytes.buffer);
  bytes.set([0xE9, 1]);
  view.setUint16(12, chip, true);
  view.setUint32(28, payload, true);
  view.setUint32(32, magic, true);
  bytes.fill(payload & 255, 36, 32 + payload);
  bytes[bytes.length - 1] = bytes.subarray(32, 32 + payload).reduce((sum, value) => sum ^ value, 0xEF);
  return { name: offset ? 'custom.bin' : 'boot.bin', bytes, offset };
}

function table(offset = 0x8000) {
  const bytes = new Uint8Array(0xC00).fill(0xFF);
  const view = new DataView(bytes.buffer);
  const rows = [[1, 0xD000, 0x1000], [0, 0x10000, 0x10000], [0, 0x20000, 0x10000]];
  rows.forEach(([type, start, size], i) => {
    const row = i * 32;
    view.setUint16(row, 0x50AA, true);
    bytes[row + 2] = type;
    view.setUint32(row + 4, start, true);
    view.setUint32(row + 8, size, true);
  });
  return { name: 'part.bin', bytes, offset };
}

const boot = image(0, 0x50);
const part = table();
const data = { name: 'config.bin', offset: 0xD000, bytes: Uint8Array.of(1, 2, 3, 4) };
const app = image(0x10000, 0xABCD5432, 204);
const ota = image(0x20000, 0xABCD5432, 168);
const shorter = image(0x10000, 0xABCD5432);
const write = (files, base) => writeEspFlash('C3', files, base);

test('ESP 包声明手填默认地址，按显式位置装入多个应用和数据，顺序任意', () => {
  for (const [chip, id] of [['C3', 5], ['S3', 9]]) {
    const flash = espPackage(chip).target.importer.flash;
    assert.deepEqual(flash.defaults.map(f => f.offset), [0, 0x8000, 0x10000]);
    const files = Object.freeze([image(ota.offset, 0xABCD5432, 168, id), part, data,
      image(app.offset, 0xABCD5432, 204, id), image(0, 0x50, 80, id)]);
    const { bytes } = flash.write(files);
    for (const file of files) assert.deepEqual(bytes.slice(file.offset, file.offset + file.bytes.length), file.bytes);
    assert.ok(bytes.slice(part.offset + part.bytes.length, data.offset).every(v => v === 0xFF));
    const merged = flash.write([{ offset: 0, name: 'combined.bin', bytes }]);
    assert.notEqual(merged.bytes.buffer, bytes.buffer);
    assert.deepEqual(merged.bytes, bytes);
  }
});

test('短应用覆盖后清除旧尾部，保留自定义分区表、配置与相邻 OTA 槽', () => {
  const original = write([boot, table(0xB000), data, app, ota]).bytes;
  const source = Buffer.from(original);
  const next = write([shorter], source);
  assert.equal(next.name, shorter.name);
  assert.match(next.summary, /更新.*0x10000.*保留/);
  assert.deepEqual(next.bytes.slice(0, app.offset), original.slice(0, app.offset));
  assert.deepEqual(next.bytes.slice(app.offset, app.offset + shorter.bytes.length), shorter.bytes);
  assert.ok(next.bytes.slice(app.offset + shorter.bytes.length, ota.offset).every(n => n === 0xFF));
  assert.deepEqual(next.bytes.slice(ota.offset), ota.bytes);
  assert.deepEqual(new Uint8Array(source), original);
  const nextOTA = write([{ ...shorter, offset: ota.offset }], next.bytes);
  assert.equal(nextOTA.bytes.length, next.bytes.length);
  assert.deepEqual(nextOTA.bytes.slice(0, ota.offset), next.bytes.slice(0, ota.offset));
  assert.deepEqual(nextOTA.bytes.slice(ota.offset, ota.offset + shorter.bytes.length), shorter.bytes);
  assert.ok(nextOTA.bytes.slice(ota.offset + shorter.bytes.length).every(v => v === 0xFF));
});

test('可单独写入数据分区或成组更新应用，扩容间隔填 0xFF', () => {
  const base = write([boot, part, shorter]).bytes;
  const update = write([data], base);
  assert.deepEqual(update.bytes.slice(data.offset, data.offset + data.bytes.length), data.bytes);
  assert.deepEqual(update.bytes.slice(app.offset), shorter.bytes);
  assert.ok(base.slice(data.offset, data.offset + data.bytes.length).every(v => v === 0xFF));
  const combined = write([ota, app, data], base);
  assert.deepEqual(combined.bytes, write([boot, part, data, app, ota]).bytes);
});

test('手动提供新的引导和分区表时从空白 Flash 开始，不沿用旧的应用或配置', () => {
  const prior = write([boot, part, data, app, ota]).bytes;
  const fresh = write([boot, table(0xA000), shorter], prior);
  assert.deepEqual(fresh.bytes, write([boot, table(0xA000), shorter]).bytes);
  assert.equal(fresh.bytes[part.offset], 0xFF);
  assert.equal(fresh.bytes[data.offset], 0xFF);
  assert.equal(fresh.bytes.length, shorter.offset + shorter.bytes.length);
  const merged = write([{ name: 'combined.bin', offset: 0, bytes: fresh.bytes }], prior);
  assert.deepEqual(merged.bytes, fresh.bytes);
});

test('拒绝半套引导、孤立应用、未校验的基底及错位，错误不改原镜像', () => {
  const base = write([boot, part, app]).bytes;
  const before = base.slice();
  assert.throws(() => write([]), /选择/);
  assert.throws(() => write([shorter]), /完整固件/);
  assert.throws(() => write([shorter], image(0, 0x600000B7).bytes), /完整固件/);
  assert.throws(() => writeEspFlash('S3', [shorter], base), /不匹配/);
  assert.throws(() => write([boot], base), /缺少/);
  assert.throws(() => write([part], base), /不能单独/);
  assert.throws(() => write([part, shorter], base), /不能单独/);
  assert.throws(() => write([boot, shorter], base), /分区表/);
  assert.throws(() => write([boot, part], base), /应用分区/);
  assert.throws(() => write([{ ...app, offset: 0 }], base), /引导程序/);
  assert.throws(() => write([{ ...app, offset: data.offset }], base), /数据分区/);
  assert.throws(() => write([{ ...data, offset: app.offset }], base), /应用程序/);
  assert.throws(() => write([{ ...shorter, offset: 0x11000 }], base), /起始地址.*0x10000.*0x20000/);
  assert.throws(() => write([image(0x10000, 0xABCD5432, 80, 9)], base), /不匹配/);
  assert.throws(() => write([{ ...app, bytes: app.bytes.slice(0, -1) }], base), /校验/);
  assert.throws(() => write([data, { ...shorter, offset: 0x13000 }], base), /分区表/);
  assert.deepEqual(base, before);
});

test('拒绝无效偏移、同址、重叠、空文件、分区溢出及 Flash 越界', () => {
  const base = write([boot, part, app]).bytes;
  for (const offset of [-1, 0.5, NaN, Infinity, '0x10000']) {
    assert.throws(() => write([{ ...app, offset }], base), /地址/);
  }
  assert.throws(() => write([shorter, app], base), /重叠/);
  assert.throws(() => write([shorter, { ...app, offset: shorter.offset + 4 }], base), /重叠/);
  assert.throws(() => write([{ ...app, bytes: new Uint8Array() }], base), /为空/);
  assert.throws(() => write([{ ...app, bytes: new Uint8Array(65537) }], base), /大小/);
  assert.throws(() => write([{ ...app, offset: 0xFFFFFF }], base), /16 MiB/);
});
