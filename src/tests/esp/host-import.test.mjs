import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import test from 'node:test';
import { readBuild, readSelection, withBuildReceipt } from '../../extension/src/firmware-import.ts';
import { espPackage } from '../../kernel/esp/package.ts';

const c3 = espPackage('C3').target;
const json = 'flasher_args.json', args = 'flash_args';
const binaries = ['temperature_led.bin', 'partition_table/partition-table.bin', 'bootloader/bootloader.bin'];
const file = (name, bytes) => new File([bytes], name);

async function host(eda, read) {
  const previous = globalThis.eda;
  globalThis.eda = eda;
  try { return await read(); }
  finally {
    if (previous === undefined) delete globalThis.eda;
    else globalThis.eda = previous;
  }
}

// The only connection between the panel's FileList and the importer is the
// message bus. Record each slice and send deliberately stale replies first.
function folder(sources, transform = bytes => bytes) {
  const build = '3-test-build', topic = 'esp-cosim-build-' + build;
  const files = sources.map(({ name, size }) => ({ name, size }));
  const reads = [];
  let done = 0, receive, ok;
  const bus = {
    subscribe(key, callback) {
      assert.equal(key, topic + '-reply');
      assert.equal(receive, undefined);
      receive = callback;
      return { cancel() { receive = undefined; } };
    },
    publish(key, request) {
      assert.equal(key, topic);
      if (request.done) { done++; ok = request.ok; return; }
      const { index, offset, length } = request;
      const source = sources[index];
      reads.push({ name: source.name, offset, length });
      assert.ok(length > 0 && length <= 65536 && offset >= 0 && offset + length <= source.size);
      const send = receive;
      source.slice(offset, offset + length).arrayBuffer().then(buffer => {
        send({ index: -1, offset, bytes: [] });
        send({ index, offset: -1, bytes: [] });
        send({ index, offset, bytes: transform([...new Uint8Array(buffer)]) });
      });
    },
  };
  return {
    reads,
    async load(target = c3, addresses, base) {
      const selection = addresses ? { build, flash: true, files: files.map((f, i) => ({ ...f, offset: addresses[i] })) } : { build, files };
      let success = false;
      try {
        return await host({ sys_MessageBus: bus }, () => withBuildReceipt(selection, async () => {
          const result = await readBuild(target, selection, base);
          success = true;
          return result;
        }, () => success));
      }
      finally {
        assert.equal(ok, success, '失败时保留面板选择，允许修改地址后重试');
        assert.equal(receive, undefined, '分块请求完成后必须取消订阅');
        assert.equal(done, 1, '成功和失败都必须通知面板释放本次选择');
      }
    },
  };
}

function selection(target, files) {
  const sys_FileSystem = {
    openReadFileDialog(extensions, multi) {
      assert.deepEqual(extensions, ['.bin']);
      assert.equal(multi, true);
      return files;
    },
  };
  return host({ sys_FileSystem }, () => readSelection(target));
}

for (const [chip, dir] of [['C3', 'thermal-led'], ['S3', 'thermal-s3']]) {
  const { target } = espPackage(chip);
  const root = new URL('../../lab/' + dir + '/', import.meta.url);
  const merged = 'temperature-led-' + chip.toLowerCase() + '.bin';
  const missing = [merged, ...[json, args, ...binaries].map(path => 'build/' + path)]
    .filter(path => !existsSync(new URL(path, root)));
  const local = { skip: missing.length ? '缺少本地 ESP-IDF 产物 · ' + missing.join('、') : false };
  const load = name => readFileSync(new URL(name, root));

  for (const [prefix, manifest] of [['', json], ['build/', json], ['', args]]) {
    test(`${chip} 目录导入 · ${prefix}${manifest} 仅分块请求清单列明的文件`, local, async () => {
      const chosen = [manifest, ...binaries].map(path => file(prefix + path, load('build/' + path)));
      const unrelated = [
        file(prefix + 'bootloader/' + json, '{}'),
        file(prefix + 'unrelated.bin', 'ignore'),
        file(prefix + 'archive/temperature_led.bin', 'ignore'),
      ];
      if (manifest === json) unrelated.push(file(prefix + args, 'ignore'));
      const panel = folder([...unrelated, ...chosen.toReversed()]);
      const image = await panel.load(target);
      assert.ok(load(merged).equals(image.bytes));
      assert.equal(image.name, binaries[0]);
      assert.match(image.summary, /0x0.*0x8000.*0x10000/);
      assert.equal(panel.reads[0].name, prefix + manifest);
      assert.deepEqual(new Set(panel.reads.map(r => r.name)), new Set(chosen.map(f => f.name)));
      for (const { name, size } of chosen) {
        const slices = panel.reads.filter(r => r.name === name);
        let next = 0;
        for (const { offset, length } of slices) {
          assert.equal(offset, next);
          next += length;
        }
        assert.equal(next, size);
      }
      assert.ok(panel.reads.filter(r => r.name === prefix + binaries[0]).length > 1);
    });
  }

  test(`${chip} 仿真 Flash · 分块传输按地址写入、仅替换应用、失败不改变旧镜像`, local, async () => {
    const bytes = load(merged);
    const parts = binaries.map(path => file(basename(path), load('build/' + path)));
    const old = await folder(parts).load(target, [0x10000, 0x8000, 0]);
    assert.ok(bytes.equals(old.bytes));
    const app = folder([parts[0]]);
    const next = await app.load(target, [0x10000], old.bytes);
    assert.ok(bytes.equals(next.bytes));
    assert.notEqual(next.bytes, old.bytes);
    assert.ok(app.reads.length > 1 && app.reads.every(r => r.name === parts[0].name));
    await assert.rejects(folder([parts[0]]).load(target, [0x10000]));
    await assert.rejects(folder([parts[0]]).load(target, [0x8000], old.bytes));
    assert.ok(bytes.equals(old.bytes));
  });

  test(`${chip} 文件选择 · 原合并镜像单选、旧版单个 File、乱序三文件均返回相同字节`, local, async () => {
    const bytes = load(merged);
    const original = file(merged, bytes);
    const parts = binaries.map(path => file(basename(path), load('build/' + path)));
    for (const files of [[original], original, parts])
      assert.ok(bytes.equals((await selection(target, files)).bytes));
    await assert.rejects(selection(target, [parts[0]]), /应用程序.*引导程序.*分区表/);
  });
}

test('仿真 Flash · 空选择、地址不合法和不支持的目标均不请求文件', async () => {
  const f = file('boot.bin', '1234');
  for (const value of [undefined, -1, 0.1, NaN, '0x0', c3.limit - 3]) {
    const panel = folder([f]);
    await assert.rejects(panel.load(c3, [value]), /地址/);
    assert.deepEqual(panel.reads, []);
  }
  await assert.rejects(folder([]).load(c3, []), /勾选/);
  const panel = folder([f]);
  await assert.rejects(panel.load({ ...c3, importer: { ...c3.importer, flash: undefined } }, [0]), /不支持/);
  assert.deepEqual(panel.reads, []);
});

test('目录没有主清单、文件缺失、清单冲突或重名时中止，不读同名候选文件', async () => {
  const list = data => file(json, JSON.stringify({ flash_files: { '0x0': 'boot/b.bin' }, ...data }));
  for (const [files, error, reads] of [
    [[file('bootloader/' + json, '{}'), file('other/build/' + args, '')], /未找到/, []],
    [[list(), file('b.bin', 'wrong')], /boot\/b\.bin.*不在/, [json]],
    [[list({ app: { file: 'boot/b.bin', offset: '0x10000' } }), file(args, '0x0 b.bin')], /不一致/, [json]],
    [[list(), list()], /重复/, []],
    [[file(json, JSON.stringify({ flash_files: { 0: '../file.bin' } }))], /相对路径/, [json]],
  ]) {
    const panel = folder(files);
    await assert.rejects(panel.load(), error);
    assert.deepEqual(panel.reads.map(r => r.name), reads);
  }
});

test('空文件、清单超限或累计大小超限时不读取越界文件，取消选择时直接返回', async () => {
  for (const size of [0, -1, 2.5, 256 * 1024 + 1]) {
    const panel = folder([{ name: json, size }]);
    await assert.rejects(panel.load(), /大小限制/);
    assert.deepEqual(panel.reads, []);
  }
  const target = { ...c3, limit: 4 };
  const a = file('a.bin', 'abcd'), b = { name: 'b.bin', size: 1 };
  const panel = folder([file(args, '0 a.bin 4 b.bin'), a, b]);
  await assert.rejects(panel.load(target), /b\.bin.*大小限制/);
  assert.ok(!panel.reads.some(r => r.name === b.name));
  await assert.rejects(selection(target, [a, b]), /b\.bin.*大小限制/);
  for (const choice of [undefined, []]) assert.equal(await selection(c3, choice), undefined);
});

test('目录分块读取拒绝缺字节、非字节及读取失败回包，并释放订阅', async () => {
  for (const corrupt of [bytes => bytes.slice(1), bytes => [256, ...bytes.slice(1)], () => null]) {
    const panel = folder([file(args, '0 bootloader.bin')], corrupt);
    await assert.rejects(panel.load(), /读取.*flash_args.*失败/);
    assert.equal(panel.reads.length, 1);
  }
});
