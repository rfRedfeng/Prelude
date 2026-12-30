import assert from 'node:assert/strict';
import test from 'node:test';
import { FlashStore, FlashUnavailable } from '../../extension/src/flash-store.ts';

const key = JSON.stringify(['项目', 'frame', 'sheet', 'U1', 'esp32c3', 'C3', 'device', 'symbol']);
const first = { name: '实验 👋.bin', bytes: Uint8Array.of(0, 255, 0, 7), summary: '应用 @ 0x10000', example: 'thermal' };
const next = { name: 'new.bin', bytes: Uint8Array.of(0, 8, 0, 9) };

// Like the desktop SDK, disallow replacing a file in place. Keep the
// filesystem when the FlashStore is replaced to simulate a client restart.
function desktop(path = 'C:\\用户\\文档\\LCEDA-Pro') {
  const files = new Map(), dirs = new Set();
  const fs = {
    async getEdaPath() { return path; },
    async existsPathInFileSystem(name) { return dirs.has(name) || files.has(name); },
    async createDirectoryInFileSystem(name) { dirs.add(name); return true; },
    async readFileFromFileSystem(name) { return files.get(name); },
    async saveFileToFileSystem(name, blob) {
      if (files.has(name)) return false;
      files.set(name, new File([blob], 'flash.bin'));
      return true;
    },
    async deleteFileInFileSystem(name) { return files.delete(name); },
  };
  const open = () => new FlashStore(fs);
  return { fs, files, dirs, open };
}

test('首次读取和空卸载均不建目录。重启后保留中文及二进制，无需全局文本编解码器', async () => {
  const { dirs, files, open } = desktop();
  assert.equal(await open().read(key), undefined);
  await open().write(key, undefined);
  assert.equal(dirs.size, 0);
  const { TextEncoder, TextDecoder } = globalThis;
  try {
    globalThis.TextEncoder = globalThis.TextDecoder = undefined;
    await open().write(key, first);
    const loaded = await open().read(key);
    assert.deepEqual(loaded, first);
    loaded.bytes.fill(0);
    assert.deepEqual(await open().read(key), first);
  } finally {
    Object.assign(globalThis, { TextEncoder, TextDecoder });
  }
  assert.equal(dirs.size, 1);
  assert.match([...files.keys()][0], /^C:\\用户\\文档\\LCEDA-Pro\\Prelude-Flash-v1\\[0-9a-f]{16}\.a\.bin$/);
});

test('同名元件跨工程、图页、UID、目标和器件分别寻址。键、文件名不能变成路径', async () => {
  const { files, open } = desktop('/local/data/');
  const ids = JSON.parse(key);
  const keys = [key, ...ids.map((_, i) => JSON.stringify(ids.with(i, '../.././bad\\path:★')))];
  const records = keys.map((_, i) => ({ name: '../CON.bin', bytes: Uint8Array.of(i + 1) }));
  const store = open();
  await Promise.all(keys.map((k, i) => store.write(k, records[i])));
  assert.equal(files.size, keys.length);
  for (const path of files.keys())
    assert.match(path, /^\/local\/data\/Prelude-Flash-v1\/[0-9a-f]{16}\.a\.bin$/);
  for (const [i, k] of keys.entries()) assert.deepEqual(await open().read(k), records[i]);
  const [a, b] = files.keys();
  files.set(a, files.get(b));
  await assert.rejects(open().read(key), /身份/);
  await assert.rejects(open().write(key, first), /身份/);
  await assert.rejects(open().write(key, undefined), /身份/);
  assert.equal(files.size, keys.length);
});

test('同一主控连续烧录按顺序提交，双槽轮换，卸载完全清除本芯片', async () => {
  const { files, open } = desktop();
  const store = open();
  const other = key + '2';
  await store.write(other, next);
  await Promise.all([first, next, first, next].map(record => open().write(key, record)));
  assert.deepEqual(await open().read(key), next);
  assert.equal(files.size, 3);
  await open().write(key, undefined);
  assert.equal(await open().read(key), undefined);
  assert.equal(files.size, 1);
  assert.deepEqual(await open().read(other), next);
});

test('卸载先删旧槽。删除被拒或虚报成功时返回错误，不会启动上一次的程序', async () => {
  for (const failAt of [1, 2]) {
    for (const lie of [true, false]) {
      const { fs, open, files } = desktop();
      await open().write(key, first);
      await open().write(key, next);
      const remove = fs.deleteFileInFileSystem;
      let n = 0;
      fs.deleteFileInFileSystem = async path => ++n === failAt ? lie : remove(path);
      await assert.rejects(open().write(key, undefined), FlashUnavailable);
      assert.deepEqual(await open().read(key), next);
      fs.deleteFileInFileSystem = remove;
      await open().write(key, undefined);
      assert.equal(files.size, 0);
    }
  }
});

test('无权限、建目录失败、路径异常和已存在文件不可读，与尚未烧录区分', async () => {
  await assert.rejects(desktop('../not-a-root').open().write(key, first), FlashUnavailable);
  const { fs, open } = desktop();
  for (const method of ['getEdaPath', 'existsPathInFileSystem', 'createDirectoryInFileSystem']) {
    const original = fs[method];
    fs[method] = async () => { throw Error('permission denied'); };
    await assert.rejects(open().write(key, first), FlashUnavailable);
    fs[method] = original;
  }
  const create = fs.createDirectoryInFileSystem;
  fs.createDirectoryInFileSystem = async () => false;
  await assert.rejects(open().write(key, first), FlashUnavailable);
  fs.createDirectoryInFileSystem = create;
  await open().write(key, first);
  fs.readFileFromFileSystem = async () => undefined;
  await assert.rejects(open().read(key), FlashUnavailable);
});

test('保存返回 false、回读缺失或不同、截断、异常，保留最后一次成功的镜像，可继续重试', async () => {
  for (const mode of ['refuse', 'throw', 'absent', 'torn', 'changed', 'partialThrow', 'writtenFalse', 'readError']) {
    const { fs, open, files } = desktop();
    const store = open();
    await store.write(key, first);
    await store.write(key, next);
    const save = fs.saveFileToFileSystem;
    const read = fs.readFileFromFileSystem;
    fs.saveFileToFileSystem = async (path, blob) => {
      if (mode === 'refuse') return false;
      if (mode === 'throw') throw Error('read only');
      if (mode === 'absent') return true;
      if (mode === 'writtenFalse') { await save(path, blob); return false; }
      if (mode === 'changed') return save(path, new Blob([blob.slice(0, -1), Uint8Array.of(88)]));
      if (mode === 'readError') fs.readFileFromFileSystem = async () => { throw Error('read failed'); };
      const ok = await save(path, blob.slice(0, -1));
      if (mode === 'partialThrow') throw Error('disk full');
      return ok;
    };
    await assert.rejects(store.write(key, first), undefined, mode);
    fs.saveFileToFileSystem = save;
    fs.readFileFromFileSystem = read;
    assert.equal(files.size, 1, mode);
    assert.deepEqual(await open().read(key), next, mode);
    await store.write(key, first);
    assert.deepEqual(await open().read(key), first, mode);
  }
});

test('最新镜像头部或正文损坏不会回退到旧槽。明确卸载可以清理损坏文件', async () => {
  for (const index of [0, 4, 12, -1]) {
    const { open, files } = desktop();
    await open().write(key, first);
    await open().write(key, next);
    const [path, blob] = [...files].at(-1);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    bytes[index === -1 ? bytes.length - 1 : index] ^= 1;
    files.set(path, new File([bytes], 'damaged'));
    await assert.rejects(open().read(key), /损坏/);
    await open().write(key, undefined);
    assert.equal(files.size, 0);
  }
});

test('正文上限为整 16 MiB。过长描述、过大文件和空输入均被拒绝', async () => {
  const { files, open } = desktop();
  const limit = 16 * 1024 * 1024;
  const bytes = new Uint8Array(limit + 1);
  bytes[limit - 1] = 91;
  await assert.rejects(open().write(key, { ...next, bytes }), /16 MiB/);
  await assert.rejects(open().write(key, { ...next, bytes: new Uint8Array() }), /无效/);
  await assert.rejects(open().write(key, { ...next, summary: 'x'.repeat(65536) }), /描述/);
  assert.equal(files.size, 0);
  await open().write(key, { ...next, bytes: bytes.subarray(0, limit) });
  const read = (await open().read(key)).bytes;
  assert.equal(read.byteLength, limit);
  assert.equal(Buffer.compare(read, bytes.subarray(0, limit)), 0);
  const [name] = files.keys();
  files.set(name, { size: 18 * 1024 * 1024, arrayBuffer() { assert.fail('too large to read'); } });
  await assert.rejects(open().read(key), /损坏/);
});

test('每份内置程序的选择在重开后可恢复，未登记的示例标识无法写入', async () => {
  const { open } = desktop();
  for (const example of ['thermal', 'pwm', 'displays']) {
    const record = { ...first, example };
    await open().write(key, record);
    assert.deepEqual(await open().read(key), record);
  }
  await assert.rejects(open().write(key, { ...first, example: 'misc.bin' }), /无效/);
  assert.equal((await open().read(key)).example, 'displays');
});

test('Prelude 对旧扩展的缓存目录不读不写', async () => {
  const { open, dirs, files } = desktop('/workspace');
  const old = '/workspace/EDA-Cosim-Flash-v1';
  await open().write(key, first);
  const [[id, image]] = files;
  files.clear();
  dirs.clear();
  dirs.add(old);
  const existing = old + '/' + id.split('/').at(-1);
  files.set(existing, image);
  assert.equal(await open().read(key), undefined);
  await open().write(key, next);
  assert.deepEqual(await open().read(key), next);
  await open().write(key, undefined);
  assert.deepEqual([...files], [[existing, image]]);
});
