import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { validate } from '../../cli/index.mjs';
import { verify } from '../../verification/index.mjs';
import { connect, json, root, temporary } from '../parity/client.mjs';

const lab = join(root, 'lab/stm32-f1');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function example(name) {
  const button = name === 'button';
  const circuit = name === 'faults' ? 'thermal-switch' : name;
  const data = {
    circuit: json('core/circuit/examples/' + circuit + '.json'),
    assets: json(button ? 'examples/headless/button.assets.json' : 'examples/verification/thermal.assets.json'),
    case: json('examples/verification/' + name + '.case.json'),
  };
  if (name === 'thermal') data.case.steps = [{ ...data.case.steps[2], us: 55000 }];
  if (name === 'faults') data.case.steps.length = 1;
  return data;
}

// Match the digest to the deliberately damaged image so the experiment
// reaches the actual processor rather than failing an integrity check.
function fixture(t, name) {
  const dir = temporary(t);
  const data = example(name);
  const { asset } = data.assets.firmware[0];
  const resource = data.assets.resources.find(row => row.id === asset);
  const original = readFileSync(join(lab, name === 'button' ? '' : 'hal', asset));
  assert.equal(hash(original), resource.sha256);
  copyFileSync(join(lab, 'hal/stm32f103.wasm'), join(dir, 'stm32f103.wasm'));
  function install(bytes) {
    writeFileSync(join(dir, asset), bytes);
    resource.sha256 = hash(bytes);
  }
  install(original);
  return { data, dir, original, install, run: () => verify(data, { root: dir }) };
}

function unverified(report, reason) {
  assert.equal(report.status, 'unverified');
  assert.match(report.error.message, reason);
  assert.equal(report.evidence, undefined);
}

test('F103 · 供电、地、复位与 BOOT0 的 11 个必接端子逐个断开均拒绝', async () => {
  const data = example('button');
  const pins = data.circuit.parts.find(p => p.uid === 'U1').terminals;
  for (const [role, pin] of Object.entries({
    VBAT: 1, NRST: 7, VSSA: 8, VDDA: 9, GND: 23, VDD: 24,
    VSS2: 35, VDD2: 36, BOOT0: 44, VSS3: 47, VDD3: 48,
  })) {
    const old = pins[role];
    pins[role] = null;
    await assert.rejects(validate(data), { code: 'supply_pin', path: 'U1.nets[' + pin + ']' });
    pins[role] = old;
  }
  assert.equal((await validate(data)).engines.U1, 'stm32f1.hsi8');
});

test('F103 · 初始栈越界、未对齐、复位非 Thumb、32 位首指令缺半字和超长 BIN', async t => {
  const f = fixture(t, 'button');
  for (const [offset, value, reason] of [
    [0, 0x20005008, /初始栈/], [0, 0x20004ffc, /初始栈/],
    [4, 0x08000008, /复位向量/], [4, 0x08010001, /复位向量/],
  ]) {
    const image = Buffer.from(f.original);
    image.writeUInt32LE(value, offset);
    f.install(image);
    unverified(await f.run(), reason);
  }
  const short = Buffer.from(f.original.subarray(0, 10));
  short.writeUInt16LE(0xf000, 8);
  f.install(short);
  unverified(await f.run(), /复位向量/);
  f.install(Buffer.concat([f.original, Buffer.alloc(65537 - f.original.length)]));
  unverified(await f.run(), /长度|大小|64 KiB/);
});

test('F103 · 截断后仅有下拉电平符合预期，也不能算作固件执行成功', async t => {
  const f = fixture(t, 'button');
  f.data.case.steps = [{ us: 40, checks: [{ kind: 'port', uid: 'U1', io: 0, level: false }] }];
  assert.equal((await f.run()).status, 'pass');
  f.install(f.original.subarray(0, 10));
  unverified(await f.run(), /程序计数器|复位向量/);
});

for (const [irq, name] of [[-1, 'thermal'], [31, 'thermal'], [32, 'faults']]) {
  test('F103 · IRQ ' + irq + ' 实际进入前拒绝偶地址、空向量和越界入口', async t => {
    const f = fixture(t, name);
    const slot = 4 * (16 + irq);
    const good = await f.run();
    assert.equal(good.status, 'pass');
    assert.ok(good.evidence.samples[0].controllers.U1.interrupts[irq] > 0);
    const address = f.original.readUInt32LE(slot);
    assert.equal(address & 1, 1);
    for (const wrong of [address - 1, 0, 0x08009001]) {
      const image = Buffer.from(f.original);
      image.writeUInt32LE(wrong, slot);
      f.install(image);
      unverified(await f.run(), new RegExp('IRQ ' + irq + ' 向量'));
    }
  });
}

test('F103 · stdio MCP 透传首个未建模寄存器地址，后续正常固件独立启动', async t => {
  const f = fixture(t, 'button');
  const { call } = await connect(t, f.dir);
  const image = Buffer.from(f.original);
  const rcc = image.indexOf(Buffer.from([0, 0x10, 0x02, 0x40]));
  assert.ok(rcc >= 8);
  image.writeUInt32LE(0x40013800, rcc); // First LDR accesses base + 0x18.
  f.install(image);
  const bad = await call('cosim_verify', f.data);
  unverified(bad, /STM32F103 PC=0x[0-9a-f]+.*0x40013818/);
  f.install(f.original);
  const fixed = await call('cosim_verify', { ...f.data, previousRunId: bad.runId });
  assert.equal(fixed.status, 'pass');
  assert.ok(fixed.stopped);
  assert.equal(fixed.comparison.change.kind, 'firmware');
  unverified(await call('cosim_report', { runId: bad.runId }), /0x40013818/);
});
