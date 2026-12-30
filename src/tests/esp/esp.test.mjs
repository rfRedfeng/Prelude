import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createAssembler, createAssetReader, createEnvironment, installPassives } from '../../core/api/index.ts';
import { installSht31 } from '../../core/devices/sht31.ts';
import { installEsp } from '../../kernel/esp/index.ts';
import { installEspTargets } from '../../kernel/esp/package.ts';

// The fixture maps a closed set of logical IDs to local build products.
// Only checksums and synthetic circuits are distributed with these tests.
const lab = new URL('../../lab/', import.meta.url);
const paths = new Map([
  ['temperature-led-c3.bin', 'thermal-led/temperature-led-c3.bin'],
  ['temperature-led-s3.bin', 'thermal-s3/temperature-led-s3.bin'],
  ['tx.bin', 'c3-core/dual-gpio/tx.bin'], ['rx.bin', 'c3-core/dual-gpio/rx.bin'],
  ...['c3.wasm', 's3.wasm', 'c3.rom', 's3.rom'].map(id => [id, 'c3-core/' + id]),
]);
async function read(id) {
  if (!paths.has(id)) throw Error('未声明的测试资源 ' + id);
  try { return await readFile(new URL(paths.get(id), lab)); }
  catch { throw Error('未验证，缺少本地测试资源 ' + id); }
}

const json = async name => JSON.parse(await readFile(new URL(name + '.json', import.meta.url)));
async function experiment(name) {
  const circuit = await json(name);
  const { firmware, resources } = await json(name + '.assets');
  return { circuit, firmware, asset: createAssetReader(resources, read) };
}

function assemble(thermal = false) {
  const models = createEnvironment();
  const drivers = new Map();
  installPassives(models);
  installEsp(models);
  if (thermal) installSht31(models, drivers);
  return createAssembler({ models, drivers });
}

test('旧装配只在集成模式提供 S3，同时保留已有的 esp32sim 绑定', () => {
  for (const integrated of [false, true]) {
    const env = createEnvironment();
    installEspTargets(env, integrated);
    assert.equal(env.targets.get('espressif.c3-wroom-02-n4.rev1').engine, 'esp32sim');
    if (integrated) assert.equal(env.targets.get('espressif.s3.virtual.v1').engine, 'esp32sim');
    else assert.throws(() => env.processors.get('esp32sim', 'esp32s3'), /不支持/);
  }
});

for (const [chip, gpio] of [['c3', 7], ['s3', 38]]) {
  test(chip + ' 独立运行编译固件，SHT31 有新读数且灯电流与本实例的 UART 一致', async () => {
    const spec = await experiment(chip);
    const session = await assemble(true).createSession(spec);
    try {
      let reads = 0, offset = 0;
      for (const [i, t] of [22.5, 30, 28].entries()) {
        session.setInput({ uid: 'U2', name: 'temperature', value: t });
        session.advanceTo(200000 * (i + 1));
        const { devices, controllers, currentsMA } = session.observe();
        assert.ok(devices.U2.reads > reads);
        reads = devices.U2.reads;
        const active = t === 30;
        assert.equal(controllers.U1.ports[gpio].level, active);
        assert.ok(active ? currentsMA.D1 > 3.50 && currentsMA.D1 < 3.53 : currentsMA.D1 === 0);
        const log = controllers.U1.uart;
        assert.ok(log.slice(offset).includes('T=' + t.toFixed(2) + ' C GPIO' + gpio + '=' + Number(active)));
        offset = log.length;
      }
    } finally { session.stop(); }
    assert.ok(session.stopped);
  });
}

test('交换 C3 和 S3 的镜像、换错后端或不同频率混用均被拒绝', async () => {
  const app = assemble(true);
  const a = await experiment('c3'), b = await experiment('s3');
  for (const [own, other] of [[a, b], [b, a]]) {
    const asset = id => id === own.firmware[0].asset ? other.asset(other.firmware[0].asset) : own.asset(id);
    await assert.rejects(app.validate({ ...own, asset }), /不匹配/);
    const firmware = [{ ...own.firmware[0], engine: other.firmware[0].engine }];
    await assert.rejects(app.validate({ ...own, firmware }), /不支持/);
  }
  a.circuit.parts.push({ ...b.circuit.parts.find(p => p.uid === 'U1'), uid: 'U3', ref: 'U3' });
  const firmware = [...a.firmware, { ...b.firmware[0], uid: 'U3' }];
  const asset = id => id.includes('s3') ? b.asset(id) : a.asset(id);
  await assert.rejects(app.createSession({ circuit: a.circuit, firmware, asset }), /同频/);
});

test('同频双 C3 各运行不同镜像，开路副本只影响本会话接收端', async t => {
  const app = assemble();
  const connected = await experiment('dual'), open = await experiment('dual');
  open.circuit.parts.find(p => p.uid === 'R1').terminals.N = null;
  const good = await app.createSession(connected);
  t.after(good.stop);
  const broken = await app.createSession(open);
  t.after(broken.stop);
  function check(session, time, tx, mirror, long) {
    session.advanceTo(time);
    const { timeUs, controllers, currentsMA } = session.observe();
    assert.equal(timeUs, time);
    assert.equal(controllers.U9.ports[5].level, tx);
    assert.equal(controllers.IC8.ports[6].level, mirror);
    assert.equal(controllers.IC8.ports[7].level, mirror);
    assert.equal(controllers.IC8.ports[4].level, long);
    assert.ok(mirror ? currentsMA.D3 > 3.5 : currentsMA.D3 === 0);
    assert.ok(long ? currentsMA.D7 > 3.5 : currentsMA.D7 === 0);
  }
  check(good, 360, true, true, false);
  assert.equal(broken.observe().timeUs, 0);
  check(broken, 360, true, false, false);
  check(good, 480, false, false, false);
  check(good, 720, true, true, true);
  check(broken, 720, true, false, false);
  good.stop();
  assert.throws(good.observe, /停止/);
  check(broken, 920, true, false, false);
});
