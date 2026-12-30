import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createHost } from '../../cli/assembly.mjs';
import { experiment } from '../../cli/input.mjs';
import { validate } from '../../cli/index.mjs';
import { evaluate, plan } from '../../verification/evaluate.mjs';
import { verify } from '../../verification/index.mjs';
import { device, target } from '../../kernel/stm32f4/target.ts';
import { lesson, trace } from './trace.mjs';
import { connect, root, json, temporary, sameEvidence } from '../parity/client.mjs';

const resources = join(root, 'lab/stm32-f4');
const options = {root: resources};

test('176 脚实体封装在普通 CircuitIR 中逐脚检查供电，错误目标与镜像拒绝', async () => {
  const {data} = lesson();
  assert.equal(device.pins.length, 176);
  assert.equal(new Set(device.pins.map(p => p.role)).size, 176);
  for (const [n, role] of [[40, 'PA0'], [43, 'PH2'], [56, 'PB0'], [57, 'PB1'], [120, 'PA9'], [121, 'PA10']])
    assert.equal(device.pins[n-1].role, role);
  assert.equal((await validate(data, options)).engines.U1, 'stm32f4.course');
  for (const n of [...target.power, ...target.ground]) {
    const bad = structuredClone(data);
    bad.circuit.parts[0].terminals[device.pins[n-1].role] = null;
    await assert.rejects(validate(bad, options), {code:'supply_pin', path:'U1.nets[' + n + ']'});
  }
  data.assets.firmware[0].target = 'stm32f103c8';
  await assert.rejects(validate(data, options), /目标不匹配/);
  const image = readFileSync(join(resources, 'normal.bin'));
  image.writeUInt32LE(0x20030008);
  assert.throws(() => target.inspect(image), /栈顶/);
  image.writeUInt32LE(0x20030000);
  image.writeUInt32LE(0x08000001 + image.length - 2, 4);
  image.writeUInt16LE(0xf000, image.length - 2);
  assert.throws(() => target.inspect(image), /复位向量/);
});

test('同一条指令停点改接四种负载，PB1 总电流与灯支路分开求证', async () => {
  const {frames, checkpoints} = await trace('normal');
  const stop = frames[checkpoints.before_svc];
  const near = (value, target) => assert.ok(Number.isFinite(value) && Math.abs(value - target) < 0.001,
    `读数 ${value}，预期约 ${target}`);
  for (const [wiring, volts, pinMA, lampMA] of [
    ['original', 0.071, -2.364, 2.364],
    ['parallel', 0.160, -5.332, 2.192],
    ['power-led', 0, 0, 2.500],
    ['resistor-only', 0.183, -6.111, undefined],
  ]) {
    const {data} = lesson('normal');
    const parts = data.circuit.parts;
    if (wiring === 'parallel') {
      parts.push({uid: 'R9', ref: 'R9', profile: 'generic.resistor', version: 1,
        terminals: {P: '3V3', N: 'LIGHT1'}, ohms: 1000});
    } else if (wiring === 'power-led') {
      parts.find(p => p.uid === 'D1').terminals.K = 'GND';
    } else if (wiring === 'resistor-only') {
      data.circuit.parts = parts.filter(p => !['D0', 'D1'].includes(p.uid));
      for (const i of [0, 1]) parts.find(p => p.uid === 'R' + i).terminals.N = 'LIGHT' + i;
    }
    const session = await createHost().app.createSession(experiment(data, resources));
    try {
      for (let i = 0; i < stop.step; i++) session.stepInstruction('U1');
      const {controllers, currentsMA} = session.observe([]);
      const {registers, ports} = controllers.U1;
      assert.equal(registers.PC, stop.regs.PC);
      assert.equal(ports[17].drive, 0);
      assert.deepEqual(ports[17].configuration, {mode: 'output', type: 'push-pull'});
      near(ports[17].volts, volts);
      near(ports[17].ma, pinMA);
      if (lampMA === undefined) assert.deepEqual(Object.keys(currentsMA), []);
      else near(currentsMA.D1, lampMA);
    } finally { session.stop(); }
  }
});

test('同一装配会话逐条核对写回、混编、异常栈与两支路电流', async () => {
  const {frames,checkpoints,status} = await trace('normal');
  assert.equal(status, 'pass');
  const at = name => frames[checkpoints[name]];
  assert.equal(at('sum_written').regs.R3, 46);
  assert.equal(at('sum_written').memory[0], 46);
  assert.deepEqual(at('max_written').memory.slice(1), [91, 0]);
  assert.equal(at('max_written').regs.R0, 91);
  assert.equal(at('copy_returned').regs.R0, 0x20002000);
  assert.equal(at('copy_returned').regs.R4, 0x13579bdf);
  assert.equal(at('copy_returned').regs.SP, at('reset').regs.SP);
  const bytes = Buffer.alloc(8);
  at('copy_returned').memory.slice(1).forEach((v,i) => bytes.writeUInt32LE(v,i*4));
  assert.equal(bytes.toString(), 'M4 lab\0\0');
  assert.deepEqual([0,1,2,3].map(i => at('sum5').regs['R'+i]), [5,10,15,20]);
  assert.equal(at('sum5').stack[0], 25);
  assert.equal(at('about_to_return').regs.R3, 0xffffff80);
  assert.equal(at('about_to_return').regs.R2, 254);
  assert.equal(at('about_to_return').regs.xPSR >>> 28, 3);
  assert.equal(at('sum_returned').regs.R0, 75);
  const outputs = frames.flatMap(f => f.accesses).filter(op => op.kind === 'write' && op.address === 0x40020414);
  assert.deepEqual(outputs.map(op => [op.bytes,op.value]),[[4,2],[4,1]]);
  const svc = at('supervisor');
  assert.equal(svc.regs.IPSR,11);
  assert.equal(svc.regs.SP + 32, at('before_svc').regs.SP);
  assert.equal(svc.stack[1], at('finished').regs.PC);
  assert.equal(at('finished').regs.IPSR,0);
  assert.equal(at('finished').regs.SP, at('before_svc').regs.SP);
  assert.ok(frames.some(f => f.regs['GPIOB.ODR'] === 2 && f.currents[0] > 2.3 && f.currents[1] < 0.01));
  assert.ok(at('finished').currents[1] > 2.3 && at('finished').currents[0] < 0.01);
  for (const f of frames) assert.equal(f.time, f.step / 16);
});

test('实例隔离、内存只读和停止，单步与批量到同一时刻', async () => {
  const {app} = createHost();
  const boot = () => app.createSession(experiment(lesson().data, resources));
  const a = await boot(), b = await boot();
  try {
    assert.throws(() => a.stepInstruction('unknown'));
    assert.throws(() => a.observe([{uid:'U1', address:0x40011004, bytes:4}]), /SRAM/);
    assert.throws(() => a.observe([{uid:'U1', address:0x2002ffff, bytes:2}]), /SRAM/);
    assert.throws(() => a.observe(Array(65).fill({})), /64/);
    const t = await trace('normal');
    const pc = t.frames[t.checkpoints.supervisor].regs.PC;
    assert.throws(() => a.runToPC('U1', pc, 0), /预算/);
    assert.equal(a.runToPC('U1', pc, 1).reached,false);
    const result = a.runToPC('U1', pc, 512);
    assert.equal(result.reached,true);
    assert.equal(result.executed,t.checkpoints.supervisor - 1);
    assert.equal(a.observe().controllers.U1.registers.IPSR,11);
    assert.equal(b.observe().controllers.U1.instructions,0);
    assert.equal(b.observe().currentsMA.D1 < 0.01,true);
    a.advanceTo(40);
    b.advanceTo(40);
    assert.deepEqual(a.observe(),b.observe());
  } finally { a.stop(); b.stop(); }
  assert.throws(() => a.stepInstruction('U1'), /停止/);
});

test('缺证、无效计数或串口截断均不作为通过证据', async () => {
  const {data} = lesson();
  const report = await verify(data, options);
  const sample = report.evidence.samples[0];
  sample.memory = [];
  delete sample.controllers.U1.registers.R4;
  sample.controllers.U1.uartDropped = 1;
  data.case.steps[0].checks.push({kind:'uart',uid:'U1',equals:''});
  const result = evaluate(data.case,report.evidence);
  assert.equal(result.status,'unverified');
  assert.deepEqual(result.steps[0].checks.filter(c=>c.status==='unverified').map(c=>c.kind),
    ['memory','memory','register','uart']);
  const quiet = {kind:'uart',uid:'U1',equals:''};
  data.case.steps[0].checks = [quiet];
  sample.controllers.U1.uartDropped = 0;
  assert.equal(evaluate(data.case,report.evidence).status,'pass');
  delete sample.controllers.U1.uartObserved;
  assert.equal(evaluate(data.case,report.evidence).status,'unverified');
  for (const rule of [{kind:'memory',address:0xffffffff,bytes:4}, {kind:'memory',address:0,bytes:3},
    {kind:'interrupts',irq:-15}, {kind:'register',name:'__proto__'}]) {
    data.case.steps[0].checks = [{uid:'U1',equals:0,...rule}];
    assert.throws(() => plan(data.case), {code:'case_format'});
  }
});

function command(t, data, expected) {
  const dir = temporary(t), args = ['cli/cosim.mjs','verify','--resources',resources];
  for (const key of ['circuit','assets','case']) {
    const file = join(dir,key+'.json');
    writeFileSync(file,JSON.stringify(data[key]));
    args.push('--'+key,file);
  }
  const file = join(dir,'report.json'), fd = openSync(file,'w');
  try {
    const run = spawnSync(process.execPath,args,{cwd:root,timeout:15000,stdio:['ignore',fd,'inherit']});
    assert.ifError(run.error);
    assert.equal(run.status,expected);
  } finally { closeSync(fd); }
  return JSON.parse(readFileSync(file));
}

test('CLI 和独立 MCP 定位三类首差并锁定复测，仅更换单线或单份固件', async t => {
  const {call} = await connect(t, resources);
  const {data:good} = lesson();
  const expected = command(t,good,0);
  const caps = await call('cosim_capabilities',{});
  assert.ok(caps.devices.some(d=>d.target === target.id && d.engine === target.engine));
  for (const [variant,first,kind] of [['open','D1','wiring'],['one-output','GPIOB.MODER','firmware'],['corrupt','R4','firmware']]) {
    const {data} = lesson(variant);
    const bad = await call('cosim_verify',data);
    assert.equal(bad.status,'fail');
    assert.equal(bad.firstDifference.name ?? bad.firstDifference.uid,first);
    const detail = await call('cosim_report',{runId:bad.runId});
    sameEvidence(detail,command(t,data,1));
    const {controllers,currentsMA} = detail.evidence.samples[0];
    assert.equal(controllers.U1.ports[17].drive,variant === 'one-output' ? null : 0);
    assert.equal(currentsMA.D1 > 2.3,variant === 'corrupt');
    const fixed = await call('cosim_verify',{...good,previousRunId:bad.runId});
    assert.equal(fixed.status,'pass');
    assert.equal(fixed.comparison.change.kind,kind);
    assert.deepEqual(fixed.comparison.firstDifference,bad.firstDifference);
    sameEvidence(await call('cosim_report',{runId:fixed.runId}),expected);
    assert.deepEqual(await call('cosim_report',{runId:bad.runId}),detail);
  }
});

test('AI 验证实际 ADC 采样和回环，拔线后只发不收，接回通过', async t => {
  const {call} = await connect(t,resources);
  const data = {circuit:json('examples/f429/circuit.json'),assets:json('lab/stm32-f4/devices.assets.json'),
    case:json('examples/f429/devices/warm.case.json')};
  const open = await call('cosim_verify',data);
  assert.equal(open.status,'fail');
  assert.equal(open.firstDifference.irq,37);
  data.circuit = json('lab/stm32-f4/devices.circuit.json');
  const fixed = await call('cosim_verify',{...data,previousRunId:open.runId});
  assert.equal(fixed.status,'pass');
  assert.equal(fixed.comparison.change.kind,'wiring');
  sameEvidence(await call('cosim_report',{runId:fixed.runId}),command(t,data,0));
});

test('AI 用同一传感器与温湿度序列，修复单处 SDA 接线并复验灯电流', async t => {
  const {call} = await connect(t,resources);
  const data = {circuit:json('lab/stm32-f4/sensor-open.circuit.json'),assets:json('lab/stm32-f4/sensor.assets.json'),
    case:json('examples/f429/sensor/temperature.case.json')};
  const bad = await call('cosim_verify',data);
  assert.equal(bad.status,'fail');
  assert.deepEqual([bad.firstDifference.uid,bad.firstDifference.kind,bad.firstDifference.timeUs,bad.firstDifference.actual],
    ['U2','reads',25000,0]);
  data.circuit = json('lab/stm32-f4/sensor.circuit.json');
  const fixed = await call('cosim_verify',{...data,previousRunId:bad.runId});
  assert.equal(fixed.status,'pass');
  assert.equal(fixed.comparison.change.kind,'wiring');
  const report = await call('cosim_report',{runId:fixed.runId});
  assert.deepEqual(report.evidence.samples.map(s => +s.currentsMA.D1.toFixed(3)),[0,2.364,0]);
  assert.ok(report.evidence.samples.every(s => s.controllers.U1.registers['ADC1.conversions'] === 0));
  sameEvidence(report,command(t,data,0));
});
