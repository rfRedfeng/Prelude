import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { parseEspManifest } from '../../kernel/esp/flash-manifest.ts';

const encode = value => new TextEncoder().encode(value);
const fromJSON = data => parseEspManifest('flasher_args.json', encode(JSON.stringify(data)));
const fromArgs = text => parseEspManifest('flash_args', encode(text));

function fixture() {
  return {
    write_flash_args: ['--flash_mode', 'dio', '--flash_size', '4MB', '--flash_freq', '80m'],
    flash_files: {
      '0x0': 'bootloader/bootloader.bin',
      '0x9000': 'partition_table/partition-table.bin',
      '0x20000': 'my-app.bin',
      '0xe000': 'ota_data_initial.bin',
    },
    bootloader: { offset: 0, file: 'bootloader/bootloader.bin', encrypted: 'false' },
    app: { offset: '0x20000', file: 'my-app.bin', encrypted: false },
    'partition-table': { offset: '0x9000', file: 'partition_table/partition-table.bin' },
    otadata: { offset: '0xe000', file: 'ota_data_initial.bin' },
    extra_esptool_args: { chip: 'esp32c3' },
  };
}

test('清单保留非默认烧录地址、角色和额外数据分区', () => {
  const data = fixture();
  data.bootloader.file = '.\\bootloader\\bootloader.bin';
  assert.deepEqual(fromJSON(data), {
    chip: 'C3',
    files: [
      { offset: 0, name: 'bootloader/bootloader.bin' },
      { offset: 0x9000, name: 'partition_table/partition-table.bin' },
      { offset: 0x20000, name: 'my-app.bin' },
      { offset: 0xe000, name: 'ota_data_initial.bin' },
    ],
    bootloader: 'bootloader/bootloader.bin',
    partition: 'partition_table/partition-table.bin',
    app: 'my-app.bin',
  });
});

test('flash_args 接受换行、引号、Windows 路径和不同参数拼写，保留文件实际偏移', () => {
  const args = '\uFEFF--chip esp32s3 --flash_mode dio --flash-freq=80m --flash_size 2MB\r\n'
    + '0x0 bootloader\\bootloader.bin\r\n0x10000 "my app.bin"\r\n32768 ./partitions.bin';
  assert.deepEqual(fromArgs(args), {
    chip: 'S3',
    files: [
      { offset: 0, name: 'bootloader/bootloader.bin' },
      { offset: 0x10000, name: 'my app.bin' },
      { offset: 0x8000, name: 'partitions.bin' },
    ],
  });
});

test('路径只允许目录下的 .bin，拒绝绝对路径、越界、重定向和特殊文件名', () => {
  const paths = ['../escape.bin', 'x/../../outside.bin', '..\\other.bin', 'a/.. /secret.bin',
    '/host.bin', 'C:\\host.bin', '\\\\server\\data.bin', 'file:///data.bin', 'https://test.invalid/test.bin',
    'a%2f..%2fboot.bin', 'host.bin:stream.bin', 'aux.bin', 'a\u0000.bin', 'a//b.bin', 'other.txt', ''];
  for (const path of paths) {
    assert.throws(() => fromJSON({ flash_files: { 0: path } }), /相对路径/, path);
    assert.throws(() => fromArgs('0x0 "' + path + '"'), /相对路径/, path);
  }
});

test('拒绝重复字段、路径别名、重复和越界地址，不能让 JSON 覆盖已有条目', () => {
  for (const text of [
    '{"flash_files":{"0x0":"a.bin","0x0":"b.bin"}}',
    '{"flash_files":{"0x0":"a.bin","0x\\u0030":"b.bin"}}',
    '{"flash_files":{"0":"x.bin"},"flash_files":{"0":"y.bin"}}',
  ]) assert.throws(() => parseEspManifest('flasher_args.json', encode(text)), /重复/);
  assert.throws(() => fromJSON({ flash_files: { '0x8000': 'a.bin', 32768: 'b.bin' } }), /重复/);
  assert.throws(() => fromArgs('0x0 a.bin 0x20000 ./A.BIN'), /重复/);
  for (const offset of ['-1', '0x1000000', '0x20z', '0.1', 'Infinity', '0x10 + 0x20', '1e3']) {
    assert.throws(() => fromJSON({ flash_files: { [offset]: 'app.bin' } }), /地址/);
  }
});

test('角色名、文件名、芯片和烧录偏移必须一致', () => {
  const f = fixture();
  for (const extra of [
    { app: { ...f.app, offset: '0x10000' } },
    { bootloader: { ...f.bootloader, file: 'different.bin' } },
    { otadata: { file: 'wrong.bin', offset: 0xe000 } },
    { 'partition-table': f.app },
    { partition_table: f['partition-table'] },
  ]) assert.throws(() => fromJSON({ ...f, ...extra }), /不一致|重复|冲突/);
  assert.throws(() => fromJSON({ ...f, chip: 'esp32s3' }), /芯片.*不一致/);
  assert.throws(() => fromJSON({ ...f, extra_esptool_args: { chip: 'esp32' } }), /芯片不支持/);
  assert.throws(() => fromArgs('--chip esp32c3 --chip esp32s3 0 boot.bin'), /芯片.*不一致/);
});

test('加密烧录、缺失条目、嵌套参数文件和命令文本均不参与装配', () => {
  const f = fixture();
  for (const patch of [
    { app: { ...f.app, encrypted: 'true' } },
    { otadata: { ...f.otadata, encrypted: true } },
    { write_flash_args: ['--encrypt'] },
    { extra_esptool_args: { encrypt_files: ['extra.bin'] } },
  ]) assert.throws(() => fromJSON({ ...f, ...patch }), /加密/);
  assert.throws(() => fromArgs('--encrypt-files 0 boot.bin'), /加密/);
  for (const text of ['@other_args', '0x0', '0x0 x.bin 0x8000', '0x0 x.bin ; echo ok',
    '--flash-mode', '--erase-all 0x0 app.bin', '0x0 "not terminated.bin'])
    assert.throws(() => fromArgs(text));
  for (const value of [null, [], {}, { flash_files: {} }, { flash_files: [] }, { flash_files: { 0: false } }])
    assert.throws(() => fromJSON(value));
  assert.throws(() => parseEspManifest('flasher_args.json', encode('{')), /格式/);
  assert.throws(() => parseEspManifest('flasher_args.json', new Uint8Array([255])), /UTF-8/);
  assert.throws(() => parseEspManifest('flash_args', new Uint8Array(256 * 1024 + 1)), /超过/);
  assert.throws(() => parseEspManifest('random.json', encode('{}')), /请选择/);
});

for (const [chip, location] of [['C3', 'release15/display/typing'], ['S3', 'thermal-s3']]) {
  const directory = new URL('../../lab/' + location + '/build/', import.meta.url);
  const inputs = ['flasher_args.json', 'flash_args'].map(file => new URL(file, directory));
  test('ESP32-' + chip + ' 实际 ESP-IDF 两份清单给出相同布局', {
    skip: inputs.every(existsSync) ? false : '未准备本地 ESP-IDF 编译目录',
  }, () => {
    const json = parseEspManifest('flasher_args.json', readFileSync(inputs[0]));
    const args = parseEspManifest('flash_args', readFileSync(inputs[1]));
    assert.equal(json.chip, chip);
    assert.deepEqual(json.files, args.files);
    for (const role of ['bootloader', 'app', 'partition']) {
      assert.ok(json.files.some(file => file.name === json[role]));
      assert.ok(existsSync(new URL(json[role], directory)));
    }
  });
}
