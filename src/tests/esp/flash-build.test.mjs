import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import test from 'node:test';
import { createAssembler, createAssetReader, createEnvironment, installPassives } from '../../core/api/index.ts';
import { installSht31 } from '../../core/devices/sht31.ts';
import { assembleEsp } from '../../kernel/esp/flash-import.ts';
import { parseEspManifest } from '../../kernel/esp/flash-manifest.ts';
import { installEsp, writeEspFlash } from '../../kernel/esp/index.ts';

const lab = new URL('../../lab/', import.meta.url);
const fixture = async name => JSON.parse(await readFile(new URL(name + '.json', import.meta.url)));
const parts = ['temperature_led.bin', 'partition_table/partition-table.bin', 'bootloader/bootloader.bin'];
const gpioImage = new URL('debug-engines/s3-gpio.bin', lab);

async function importBuild(build, chip, manifest) {
  // Only read known fixture files, even if a local build manifest changes.
  const load = async name => ({ name, bytes: await readFile(new URL(name, build)) });
  if (!manifest) {
    const selection = await Promise.all(parts.map(load));
    return assembleEsp(chip, selection.map(({ name, bytes }) => ({ name: basename(name), bytes })));
  }
  const list = await load(manifest);
  const names = parseEspManifest(list.name, list.bytes).files.map(f => f.name);
  assert.deepEqual(names.toSorted(), parts.toSorted());
  return assembleEsp(chip, [list, ...await Promise.all(names.map(load))]);
}

// Explicit addresses from the two test projects' flash_args. The order is
// intentionally reversed, just as it can be in a user's SPI flash dialog.
async function manualFlash(build, chip, previous) {
  const [app, table, loader] = await Promise.all(parts.map(async (path, i) => ({
    name: basename(path), offset: [0x10000, 0x8000, 0][i], bytes: await readFile(new URL(path, build)),
  })));
  if (!previous) return writeEspFlash(chip, [app, table, loader]);
  const bytes = await readFile(previous);
  // The kit's S3 GPIO example is merged flash with a single app at 0x10000.
  const old = { name: basename(previous.pathname), offset: app.offset,
    bytes: previous === gpioImage ? bytes.subarray(app.offset) : bytes };
  const base = writeEspFlash(chip, [old, table, loader]).bytes;
  const saved = base.slice();
  assert.notDeepEqual(old.bytes, app.bytes);
  const updated = writeEspFlash(chip, [app], base);
  const appEnd = app.offset + app.bytes.length;
  assert.notEqual(updated.bytes.buffer, base.buffer);
  assert.deepEqual(base, saved, '写入不得破坏上一次固件');
  assert.deepEqual(updated.bytes.subarray(0, app.offset), saved.subarray(0, app.offset));
  assert.equal(updated.bytes.length, Math.max(saved.length, appEnd));
  assert.ok(app.bytes.equals(updated.bytes.subarray(app.offset, appEnd)));
  assert.ok(updated.bytes.subarray(appEnd).every(byte => byte === 0xFF), '旧应用尾部应擦除');
  if (old.bytes.length < app.bytes.length) {
    // Also cover shrinking the app when this fixture is the shorter image.
    const back = writeEspFlash(chip, [old], updated.bytes).bytes;
    assert.equal(back.length, updated.bytes.length);
    assert.ok(back.subarray(app.offset + old.bytes.length).every(byte => byte === 0xFF));
  }
  return { ...updated, appEnd };
}

for (const [chip, directory, gpio] of [['C3', 'thermal-led', 7], ['S3', 'thermal-s3', 38]]) {
  const id = chip.toLowerCase();
  const build = new URL(directory + '/build/', lab);
  const backend = new URL('c3-core/', lab);
  const localApp = new URL(chip === 'C3' ? 'release15/pwm/build/pwm_breath.bin'
    : 'iot-study-v000/s3/build/iot_sample.bin', lab);
  const previousApp = chip === 'S3' && !existsSync(localApp) ? gpioImage : localApp;
  test(`ESP32-${chip} · 空白 SPI Flash 不能只写入应用`, async t => {
    const path = new URL(parts[0], build);
    if (!existsSync(path)) return t.skip('缺少本地温控应用');
    const app = { name: parts[0], offset: 0x10000, bytes: await readFile(path) };
    assert.throws(() => writeEspFlash(chip, [app]), /引导程序.*分区表.*完整固件/);
  });

  for (const { source, manifest, manual, previous } of [
    { source: 'flasher_args.json', manifest: 'flasher_args.json' },
    { source: 'flash_args', manifest: 'flash_args' },
    { source: '直接多选三个 .bin' },
    { source: 'SPI Flash 按地址乱序写入三段', manual: true },
    { source: 'SPI Flash 保留引导程序与分区表、仅更新应用', manual: true, previous: previousApp },
  ]) {
    test(`ESP32-${chip} · ${source} 组装的真实固件启动后能读温度并驱动灯`, async t => {
      const missing = [...parts, manifest].filter(name => name && !existsSync(new URL(name, build)));
      if (previous && !existsSync(previous)) missing.push(basename(previous.pathname));
      for (const file of [id + '.wasm', id + '.rom']) {
        if (!existsSync(new URL(file, backend))) missing.push(file);
      }
      if (missing.length) return t.skip('缺少本地编译产物或仿真资源 · ' + missing.join('、'));

      if (previous === gpioImage) t.diagnostic('开发包使用 s3-gpio.bin 的应用分区作为旧固件，并反向验证缩短应用后尾部擦除');
      const image = manual ? await manualFlash(build, chip, previous) : await importBuild(build, chip, manifest);
      const circuit = await fixture(id);
      const { firmware, resources } = await fixture(id + '.assets');
      // A shorter replacement app may leave bytes beyond its end. Verify
      // the active image against the pinned hash, then boot the entire flash.
      const checked = createAssetReader(resources, async key => key === firmware[0].asset
        ? image.bytes.subarray(0, image.appEnd) : readFile(new URL(key, backend)));
      const asset = async key => {
        const verified = await checked(key);
        return key === firmware[0].asset ? image.bytes : verified;
      };
      const models = createEnvironment();
      const drivers = new Map();
      installPassives(models);
      installEsp(models);
      installSht31(models, drivers);
      const session = await createAssembler({ models, drivers }).createSession({ circuit, firmware, asset });
      try {
        let reads = 0, offset = 0;
        for (const [i, temperature] of [22.5, 30, 28].entries()) {
          session.setInput({ uid: 'U2', name: 'temperature', value: temperature });
          session.advanceTo((i + 1) * 200000);
          const { devices, controllers, currentsMA } = session.observe();
          const on = temperature === 30;
          assert.ok(devices.U2.reads > reads);
          assert.equal(controllers.U1.ports[gpio].level, on);
          assert.ok(on ? currentsMA.D1 > 3.50 && currentsMA.D1 < 3.53 : currentsMA.D1 === 0);
          const uart = controllers.U1.uart;
          assert.ok(uart.slice(offset).includes(`T=${temperature.toFixed(2)} C GPIO${gpio}=${Number(on)}`));
          reads = devices.U2.reads;
          offset = uart.length;
        }
      } finally {
        session.stop();
      }
    });
  }
}
