import assert from 'node:assert/strict';
import test from 'node:test';
import { Targets } from '../../kernel/sdk.ts';
import { target as f103 } from '../../kernel/stm32f1/target.ts';
import { target as f429 } from '../../kernel/stm32f4/target.ts';

function row(type, offset, data = []) {
  const bytes = [data.length, offset >>> 8, offset & 255, type, ...data];
  bytes.push(-bytes.reduce((a, b) => a + b, 0) & 255);
  return ':' + Buffer.from(bytes).toString('hex');
}
const chip = { uid: 'U1', profile: 'test' };
const base = row(4, 0, [8, 0]), eof = row(1, 0);
const vectors = row(0, 0, [0, 0x50, 0, 0x20, 0x11, 0, 0, 8]);
const code = row(0, 16, [0xfe, 0xe7]);
const encode = (...records) => Buffer.from(records.join('\r\n') + '\r\n');

test('HEX 保留文件名、主 Flash 位置和稀疏区，重开时只验证解码过的字节', () => {
  for (const target of [f103, f429]) {
    const targets = new Targets();
    targets.register(chip.profile, target);
    const input = encode(base, code, vectors, row(5, 0, [8, 0, 0, 17]), eof);
    const result = targets.bind(chip, 'app.HEX', input);
    assert.equal(result.name, 'app.HEX');
    assert.deepEqual([...result.bytes], [0, 0x50, 0, 0x20, 0x11, 0, 0, 8, ...Array(8).fill(0xff), 0xfe, 0xe7]);
    assert.deepEqual(targets.bindImage(chip, result.name, result.bytes), result);
    assert.deepEqual(targets.bind(chip, 'app.bin', result.bytes).bytes, result.bytes);
  }
});

test('错误的 HEX 不得忽略校验和、覆盖向量、越过 Flash 或将空洞当作复位代码', () => {
  const targets = new Targets();
  targets.register(chip.profile, f103);
  const bind = (...records) => targets.bind(chip, 'x.hex', encode(...records));
  assert.throws(() => bind(base, vectors, code, ':0000000100'), /校验和/);
  assert.throws(() => bind(base, vectors, code), /结束记录/);
  assert.throws(() => bind(base, vectors, code, eof, code), /结束记录/);
  assert.throws(() => bind(base, vectors, code, row(0, 0, [2]), eof), /冲突/);
  assert.throws(() => bind(base, vectors, code, row(4, 0, [8, 1]), code, eof), /超出/);
  assert.throws(() => bind(base, vectors, row(0, 40, [0, 0]), eof), /启动指令/);
  assert.throws(() => bind(base, code, eof), /复位向量/);
  assert.throws(() => bind(base, vectors, row(0, 16, [0, 0xf0]), eof), /启动指令/);
  assert.throws(() => bind(base, vectors, code, row(6, 0), eof), /记录类型/);
});
