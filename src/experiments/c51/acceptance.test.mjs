import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createAssembler, createAssetReader, createEnvironment, installPassives } from '../../core/api/index.ts';
import { evaluate } from '../../verification/evaluate.mjs';
import { install8051, parseHex, profile } from './processor.mjs';

const read = path => readFile(new URL(path, import.meta.url));
const built = id => read('../../lab/c51-research/' + id);
const circuit = JSON.parse(await read('button.json'));
const assets = String(await built('assets.sha256')).trim().split('\n').map(row => {
  const [sha256, id] = row.split('  ');
  return { id, sha256 };
});
const asset = createAssetReader(assets, built);
const models = createEnvironment();
installPassives(models);
install8051(models);
const app = createAssembler({ models });
const target = models.targets.get(profile);
const firmware = [{ uid: 'U1', target: target.id, engine: target.engine, asset: 'button.ihx' }];
const experiment = { circuit, firmware, asset };

const contact = value => ({ uid: 'SW1', name: 'closed', value });
const step = (us, input, level, min, max) => ({
  us, inputs: [input], checks: [
    { kind: 'port', uid: 'U1', io: 8, level },
    { kind: 'port', uid: 'U1', io: 16, level },
    { kind: 'current', uid: 'D1', ...(level ? { equals: 0 } : { min, max }) },
  ],
});
const scenario = { version: 1, name: '8051 灌电流点亮', steps: [
  step(1500, contact(false), true),
  step(100, contact(true), false, 3.50, 3.53),
  step(100, { uid: 'R1', name: 'ohms', value: 1000 }, false, 1.20, 1.30),
  step(100, contact(false), true),
] };

async function replay(input, split = false) {
  await app.validate(input);
  const sim = await app.createSession(input);
  const initial = sim.observe(), samples = [];
  let us = 0;
  try {
    for (const step of scenario.steps) {
      sim.setInput(step.inputs[0]);
      if (split) sim.advanceTo(us + step.us / 2);
      us += step.us;
      sim.advanceTo(us);
      samples.push(sim.observe());
    }
  } finally { sim.stop(); }
  return { samples, ...evaluate(scenario, { initial, samples, stopped: sim.stopped }) };
}

test('SDCC 固件从 P1.0 读输入，经 P2.0 灌电流，松开与换阻按相同时刻复现', async () => {
  const report = await replay(experiment);
  assert.equal(report.status, 'pass');
  assert.deepEqual(await replay(experiment, true), report);
  assert.deepEqual(report.samples.map(s => +s.currentsMA.D1.toFixed(3)), [0, 3.514, 1.25, 0]);
  const pins = report.samples[1].controllers.U1.ports;
  assert.equal(pins[8].drive, null);
  assert.equal(pins[16].drive, 0);
  assert.ok(pins[16].ma < -3.50 && pins[16].ma > -3.53);
});

test('只改按键网络即验收失败，恢复后在新会话重新通过', async () => {
  const wrong = structuredClone(circuit);
  wrong.parts.find(p => p.uid === 'SW1').terminals.B = 'BROKEN';
  const report = await replay({ ...experiment, circuit: wrong });
  assert.equal(report.status, 'fail');
  assert.equal(report.firstDifference.timeUs, 1600);
  assert.equal(report.firstDifference.io, 8);
  assert.deepEqual(report.samples.map(s => s.currentsMA.D1), [0, 0, 0, 0]);
  assert.equal((await replay(experiment)).status, 'pass');
});

test('独立装配两个同型号 CPU，无会话串扰，P0 释放时无内置上拉', async () => {
  const other = structuredClone(circuit);
  other.parts[0].terminals['P0.0'] = 'PROBE';
  const a = await app.createSession(experiment);
  try {
    const b = await app.createSession({ ...experiment, circuit: other });
    try {
      a.setInput(contact(true));
      b.advanceTo(1600);
      a.advanceTo(1600);
      assert.ok(a.observe().currentsMA.D1 > 3.5);
      assert.equal(b.observe().currentsMA.D1, 0);
      assert.equal(b.observe().controllers.U1.ports[0].quality, 'floating');
    } finally { b.stop(); }
    a.setInput(contact(false));
    a.advanceTo(1700);
    assert.equal(a.observe().currentsMA.D1, 0);
  } finally { a.stop(); }
  assert.throws(() => createEnvironment().targets.get(profile), /未安装/);
});

test('供电缺失、5 V 请求、篡改镜像和损坏的 HEX 拒绝启动', async () => {
  const off = structuredClone(circuit);
  off.parts[0].terminals.VDD = null;
  await assert.rejects(app.validate({ ...experiment, circuit: off }), { code: 'supply_pin' });
  const high = structuredClone(circuit);
  high.supply.volts = 5;
  await assert.rejects(app.validate({ ...experiment, circuit: high }), { code: 'supply_range' });
  const damaged = createAssetReader(assets, async id => {
    const bytes = await built(id);
    bytes[0] ^= 1;
    return bytes;
  });
  await assert.rejects(app.validate({ ...experiment, asset: damaged }), /SHA-256/);
  const hex = new TextDecoder().decode(await asset('button.ihx')).trim().split(/\r?\n/);
  const parse = lines => parseHex(new TextEncoder().encode(lines.join('\r\n')));
  assert.deepEqual(parse(hex), parse([...hex.slice(0,-1).reverse(), hex.at(-1)]));
  assert.throws(() => parse(hex.slice(0, -1)), /结束/);
  assert.throws(() => parse([hex[0], ...hex]), /重叠/);
  assert.throws(() => parse([':0100000000EE', hex.at(-1)]), /校验和/);
  assert.throws(() => parse([':020000040001F9', ...hex]), /仅支持/);
  assert.throws(() => parse([':02FFFF00000000', ...hex]), /超出/);
});

test('执行到未加载的地址、访问外部 RAM 或使用未支持的中断时停止', async () => {
  // NOP followed by a hole, MOVX A,@DPTR, SETB EA, respectively.
  for (const [row, code] of [[':0100000000FF', 9], [':01000000E01F', 7], [':02000000D2AF7D', 8]]) {
    const bytes = new TextEncoder().encode(row + '\n:00000001FF\n');
    const sim = await app.createSession({ ...experiment, asset: id => id === 'button.ihx' ? bytes : asset(id) });
    try {
      assert.throws(() => sim.advanceTo(3), new RegExp('8051 .* · ' + code));
      assert.ok(sim.stopped);
    } finally { sim.stop(); }
  }
});

// Small targeted instruction streams exercise the same HEX reader, Wasm CPU,
// circuit and acceptance criteria as the compiled SDCC example.
function image(...parts) {
  const rows = parts.map(([address, hex]) => {
    const data = Buffer.from(hex, 'hex');
    const row = [data.length, address >> 8, address & 255, 0, ...data];
    row.push(-row.reduce((a, b) => a + b, 0) & 255);
    return ':' + Buffer.from(row).toString('hex');
  });
  const bytes = new TextEncoder().encode([...rows, ':00000001FF', ''].join('\n'));
  return { ...experiment, asset: id => id === 'button.ihx' ? bytes : asset(id) };
}

const loop = 'a29092a080fa'; // MOV C,P1.0 / MOV P2.0,C / SJMP back

test('按实际 PC 检查指令的每个字节和 MOVC 读表地址，允许跳过空洞', async () => {
  await assert.rejects(replay(image([0, '7590'], [3, loop])), /8051 .* · 9/);
  await assert.rejects(replay(image([0, '80'], [2, loop])), /8051 .* · 9/);
  await assert.rejects(replay(image([0, '90ffff93' + loop])), /8051 .* · 9/);
  await assert.rejects(replay(image([0, 'a5' + loop])), /8051 .* · 10/);
  assert.equal((await replay(image([0, '8001'], [3, loop]))).status, 'pass');
});

test('拒绝实际访问扩展 SFR、串口、定时器，区分直接寻址、位、立即数和未执行的数据', async () => {
  for (const prefix of ['758e01', 'e58e', '759942', '758901', 'e599', '858e20', '85208e', 'a298', 'd28c']) {
    await assert.rejects(replay(image([0, prefix + loop])), /8051 .* · 8/, prefix);
  }
  assert.equal((await replay(image([0, '748e8003759901' + loop]))).status, 'pass');
});

test('按键拉低 P1.0 时 ORL P1,#02 读锁存器，MOV C,P1.0 读引脚，松开后灯灭', async () => {
  const report = await replay(image([0, 'd290439002a29092a080f7']));
  assert.equal(report.status, 'pass');
  assert.deepEqual(report.samples.map(s => +s.currentsMA.D1.toFixed(3)), [0, 3.514, 1.25, 0]);
});
