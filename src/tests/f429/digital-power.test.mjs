import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTools } from '../../tools/cosim-mcp/tools.mjs';
import { verify } from '../../verification/index.mjs';
import { root, json, sameEvidence } from '../parity/client.mjs';
import { PidMailbox } from '../../kernel/stm32f4/devices/pid.ts';
import { fixture } from '../../examples/f429/digital-power/circuit.mjs';
import { createAssembler } from '../../core/api/index.ts';
import { stm32Firmware } from '../../kernel/stm32/image.ts';

const asset = f => readFileSync(new URL('../../lab/stm32-f4/' + f, import.meta.url));
async function create(t, change = () => {}) {
  const { circuit, firmware, models } = fixture();
  change(circuit);
  const s = await createAssembler({ models }).createSession({ circuit, firmware, asset });
  t.after(() => s.stop());
  return s;
}

test('Buck · Intel HEX 和 BIN 恢复相同的 Flash', () => {
  assert.deepEqual(Buffer.from(stm32Firmware().decodeHex(asset('buck.hex'), 1024 * 1024)), asset('buck.bin'));
});

test('F429 TIM3 + ADC1 经真实分压网络闭环调压，负载和输入分别阶跃', async t => {
  const s = await create(t);
  const step = us => {
    s.advanceTo(us);
    const r = s.observe(), reg = r.controllers.U1.registers;
    const out = r.loads.find(p => p.ref === 'R5').drop;
    const adc = reg['ADC1.DR'], ccr = reg['TIM3.CCR3'];
    t.diagnostic(JSON.stringify({us, out, adc, ccr, conversions:reg['ADC1.conversions']}));
    assert.ok(Math.abs(out / 2 - adc * 3.3 / 4095) < 0.02);
    assert.ok(Math.abs(us / 25 - reg['ADC1.conversions']) <= 2);
    return { out, ccr };
  };
  const start = step(16000);
  assert.ok(Math.abs(start.out - 2.5) < 0.04);
  s.setInput({ uid:'EL1', name:'closed', value:true });
  const checkTransient = (start, min, max, recoveryUs) => {
    // Observe once per PWM period to catch excursions hidden by endpoints.
    const volts = [];
    for (let delta = 25; delta <= recoveryUs + 500; delta += 25) {
      s.advanceTo(start + delta);
      const output = s.observe().loads.find(row => row.ref === 'R5').drop;
      volts.push(output);
      assert.ok(output >= min && output <= max, (start + delta) + ' us: ' + output);
      if (delta >= recoveryUs) assert.ok(Math.abs(output - 2.5) <= 0.04, 'recovery: ' + output);
    }
    t.diagnostic(JSON.stringify({ start, min:Math.min(...volts), max:Math.max(...volts), recoveryUs }));
    return volts;
  };
  const sag = checkTransient(16000, 2.28, 2.55, 1000);
  assert.ok(Math.min(...sag) < start.out - 0.08);
  const loaded = step(26000);
  assert.ok(loaded.ccr > start.ccr && Math.abs(loaded.out - 2.5) < 0.04);
  s.setInput({ uid:'J1', name:'volts', value:6 });
  const rise = checkTransient(26000, 2.45, 2.72, 3000);
  assert.ok(Math.max(...rise) > loaded.out + 0.08);
  const raised = step(40000);
  assert.ok(raised.ccr < loaded.ccr && Math.abs(raised.out - 2.5) < 0.04);
});

test('拔掉反馈线时指出具体悬空引脚', async t => {
  const s = await create(t, c => { c.parts[0].terminals.PA0 = null; });
  assert.throws(() => s.advanceTo(200), /PA0.*悬空/);
});

test('3V3 入口断开后 MCU 停止执行，上电时从向量表重新启动', async t => {
  const s = await create(t, c => c.parts.push({uid:'J2',ref:'J2',profile:'prelude.rail',version:1,terminals:{NET:'3V3'},power:{volts:3.3}}));
  const step = us => { s.advanceTo(us); return s.observe().controllers.U1; };
  const toggle = value => s.setInput({uid:'J2',name:'closed',value});
  assert.equal(step(100).instructions, 0);
  toggle(true);
  const live = step(600);
  assert.ok(live.registers['ADC1.conversions'] > 10);
  toggle(false);
  const held = step(1000);
  assert.equal(held.registers['POWER.on'], 0);
  assert.equal(held.instructions, live.instructions);
  toggle(true);
  const fresh = step(1100);
  assert.equal(fresh.registers['POWER.on'], 1);
  assert.equal(fresh.registers['POWER.restarts'], live.registers['POWER.restarts']+1);
  assert.ok(fresh.registers['ADC1.conversions'] > 0 && fresh.registers['ADC1.conversions'] < 5);
});

test('USB-C 经 AMS1117 供给 F429，过载欠压与拔插均触发掉电和固件重启', async t => {
  const s = await create(t, circuit => {
    const part = (uid, profile, terminals, data = {}) => ({ uid, ref:uid, profile, terminals, version:1, ...data });
    circuit.parts.push(
      part('J2', 'prelude.usb-c', { VBUS:'USB', GND:'GND' }, { power:{ volts:5, limitMa:250, riseUs:500 } }),
      part('VR1', 'ams.ams1117-33', { IN:'USB', OUT:'3V3', GND:'GND' }),
      part('C2', 'generic.capacitor', { P:'3V3', N:'GND' }, { farads:22e-6 }),
      part('EL2', 'prelude.load', { P:'3V3', GND:'GND' }, { power:{ mode:'CC', value:350 } }),
    );
  });
  function step(us, expected, restarts) {
    s.advanceTo(us);
    const r = s.observe(), cpu = r.controllers.U1;
    const rail = r.branches.find(p => p.uid === 'VR1');
    assert.equal(cpu.registers['POWER.on'], expected);
    assert.equal(cpu.registers['POWER.restarts'], restarts);
    if (expected) {
      assert.equal(rail.status, '稳压');
      assert.ok(Math.abs(rail.vout - 3.3) < 0.01);
      assert.ok(cpu.registers['ADC1.conversions'] > 0);
    } else {
      assert.ok(rail.vout < 2.95);
    }
    return cpu.instructions;
  }
  const toggle = (uid, value) => s.setInput({ uid, name:'closed', value });
  assert.equal(step(50, 0, 0), 0);
  toggle('J2', true);
  assert.ok(step(1500, 1, 1) > 0);
  toggle('EL2', true);
  const held = step(2600, 0, 1);
  assert.equal(step(3200, 0, 1), held);
  toggle('EL2', false);
  assert.ok(step(4300, 1, 2) > held);
  toggle('J2', false);
  const off = step(6000, 0, 2);
  toggle('J2', true);
  assert.ok(step(8000, 1, 3) > off);
});

test('F429 PID · 固件主动登记、整组确认、计时器真实改变、掉电清除', async t => {
  const s = await create(t, c => c.parts.push({uid:'J2',ref:'J2',profile:'prelude.rail',version:1,terminals:{NET:'3V3'},power:{volts:3.3, enabled:true}}));
  const r = () => s.observe().controllers.U1.registers;
  const write = input => s.setInput({uid:'U1', name:'pid', value:JSON.stringify(input)});
  const settings = {kp:0.25, ki:1/128, kd:1.5, target:2.2};
  assert.throws(() => write(settings), /未登记/);
  s.advanceTo(6000);
  const before = r();
  assert.deepEqual(['ready','kp','ki','kd','target','periodUs','seq','ack'].map(k => before['PID.' + k]),
    [1,.25,1/128,1.5,2.5,25,0,0]);
  for (const patch of [{kp:-1}, {ki:0.126}, {kd:8.1}, {target:3.31}, {kp:'1'}, {target:null}, {ki:undefined}, {unknown:1}])
    assert.throws(() => write({...settings, ...patch}), /PID/);
  assert.equal(r()['PID.seq'],0);
  write(settings);
  const pending = r();
  assert.deepEqual([pending['PID.seq'], pending['PID.ack'], pending['PID.target']], [1,0,2.5]);
  assert.throws(() => write(settings), /等待固件确认/);
  s.advanceTo(6100);
  const accepted = r();
  assert.deepEqual([accepted['PID.seq'], accepted['PID.ack'], accepted['PID.target']], [1,1,2.2]);
  s.advanceTo(11000);
  const after = r();
  const volts = s.observe().loads.find(p => p.ref === 'R5').drop;
  assert.ok(Math.abs(volts - 2.2) < 0.04 && Math.abs(volts - after['PID.feedback']) < .02);
  assert.equal(after['PID.duty'], after['TIM3.CCR3'] / 4);
  assert.ok(after['PID.duty'] < before['PID.duty']);
  // Remove all control action. A status-only implementation cannot pass.
  write({kp:0, ki:0, kd:0, target:2.2});
  s.advanceTo(11100);
  const off = r();
  assert.equal(off['PID.ack'],2);
  assert.equal(off['TIM3.CCR3'],0);
  assert.equal(off['PID.duty'],0);
  assert.equal(off['PID.saturated'],1);
  assert.equal(after['PID.saturated'],0);
  write(settings);
  s.setInput({uid:'J2', name:'closed', value:false});
  s.advanceTo(11200);
  assert.equal(r()['PID.ready'],undefined);
  assert.throws(() => write(settings), /未登记/);
  s.setInput({uid:'J2', name:'closed', value:true});
  s.advanceTo(11400);
  const fresh = r();
  assert.deepEqual([fresh['PID.seq'], fresh['PID.ack'], fresh['PID.target']], [0,0,2.5]);
});

test('F429 PID · 没有接入接口的普通固件不可调参', async t => {
  const { circuit, firmware, models } = fixture();
  // Tiny independent image with a valid vector table, WFI and B .-2.
  const idle = Uint8Array.of(0,0,3,32, 9,0,0,8, 0x30,0xbf,0xfd,0xe7);
  firmware[0].asset = 'idle.bin';
  const s = await createAssembler({ models }).createSession({ circuit, firmware,
    asset: name => name === 'idle.bin' ? idle : asset(name) });
  t.after(() => s.stop());
  s.advanceTo(100);
  assert.equal(s.observe().controllers.U1.registers['PID.ready'],undefined);
  assert.throws(() => s.setInput({uid:'U1', name:'pid', value:'{}'}), /未登记/);
});

test('PID · 中断内提交新一组参数时，旧应答不提前生效或覆盖新请求', () => {
  const mail = new PidMailbox();
  assert.throws(() => mail.request('{}'), /登记/);
  for (const [index, value] of [1024,32,6144,2500,25].entries())
    mail.write(8 + 4 * index, value);
  const publish = seq => { mail.write(28,0); mail.write(32,seq); };
  publish(0);
  const previous = mail.read(4);
  mail.request(JSON.stringify({kp:0.3,ki:0.008,kd:1.2,target:2.33}));
  publish(previous);
  const pending = mail.status();
  assert.equal(pending.target,2.5);
  assert.equal(pending.ack,0);
  assert.equal(pending.seq,1);
  assert.equal(mail.read(20),2330);
  publish(mail.read(4));
  const ready = mail.status();
  assert.equal(ready.target,2.33);
  assert.equal(ready.saturated,undefined);
  mail.write(28,0xc0000000 | (8000 << 16));
  mail.write(32,ready.ack);
  assert.equal(mail.status().saturated,true);
  assert.equal(mail.status().duty,80);
  assert.equal(ready.kp,Math.round(.3*4096)/4096);
  assert.equal(ready.seq,ready.ack);
  ready.kp = 99;
  assert.notEqual(mail.status().kp,99);
  assert.throws(() => mail.write(32,1), /无效/);
});

test('F429 PID · 命令行验收入口与 MCP 工具对同一组参数给出一致的原始观测', async t => {
  const resources = join(root,'lab/stm32-f4');
  const input = {
    circuit:json('lab/stm32-f4/buck.circuit.json'), assets:json('lab/stm32-f4/buck.assets.json'),
    case:json('examples/f429/digital-power/pid.case.json'),
  };
  const expected = await verify(input, {root:resources, origin:'cli'});
  assert.equal(expected.status,'pass');
  const call = createTools({root:resources});
  t.after(() => call.close());
  const summary = await call('cosim_verify',input);
  assert.equal(summary.isError,false);
  const result = await call('cosim_report',{runId:summary.structuredContent.runId});
  assert.equal(result.isError,false);
  sameEvidence(result.structuredContent,expected);
});
