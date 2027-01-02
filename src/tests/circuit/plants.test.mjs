import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssembler, createEnvironment, installPassives } from '../../core/api/index.ts';
import { createPlant, plantDefaults, plantProfiles, thermalFeedback } from '../../core/plants/index.ts';
import { Sht31 } from '../../core/devices/sht31.ts';
import timer from '../../core/circuit/examples/ne555.json' with { type: 'json' };
import sht31 from '../../sensor-sdk/examples/sht31.binding.json' with { type: 'json' };

const near = (a,b,eps=1e-8) => assert.ok(Math.abs(a-b)<eps, a+' vs '+b);

test('通用一阶按实际电压归一化，保留边沿前的响应，悬空回到偏置，不虚构负载', () => {
  const plant = createPlant({kind:'firstOrder', unit:'kPa', gain:100, offset:-10, supplyV:5, tauS:2});
  const start = plant.sample(0, 2.5);
  assert.equal(start.ma, null);
  assert.equal(start.unit, 'kPa');
  assert.equal(start.value, -10);
  assert.equal(start.duty, 0.5);
  const edge = plant.sample(2e6, 9);
  near(edge.value, -10 + 50 * (1 - Math.exp(-1)));
  assert.equal(edge.duty, 1);
  const off = plant.sample(4e6, null);
  near(off.value, 90 + (edge.value - 90) * Math.exp(-1));
  assert.ok(off.floating && off.duty === 0 && off.ma === null);
  near(plant.sample(6e6, -5).value, -10 + (off.value + 10) * Math.exp(-1));
  near(plant.sample(8e6, 5).value, -10 + (off.value + 10) * Math.exp(-2));
  plant.update({unit:'kPa', gain:-3, offset:4, tauS:1});
  assert.throws(() => plant.update({unit:'bar', gain:3}), /重新采集/);
  const last = plant.sample(40e6, 5);
  near(last.value, 1);
  assert.equal(last.unit, 'kPa');
});

test('一阶控制在电压限幅后应用控制输出，默认参数和模型登记匹配', () => {
  assert.deepEqual(plantProfiles[0].fields, ['gain','offset','tauS']);
  assert.equal(plantProfiles[0].kind, 'firstOrder');
  for (const {kind, fields} of plantProfiles) {
    const defaults = plantDefaults(kind);
    for (const key of fields) assert.ok(Number.isFinite(defaults[key]));
    assert.equal(createPlant(defaults).sample(0, 0).unit, defaults.unit);
  }
  const p = createPlant({kind:'firstOrder', mode:'pi'});
  const edge = p.sample(0, 6.6);
  near(edge.duty, 0.5);
  near(p.sample(1000, 0).value, 0.5 * (1 - Math.exp(-0.001)));
  const independent = createPlant({kind:'firstOrder'});
  assert.equal(independent.sample(1000, 0).value, 0);
});

test('自定义单位支持工程符号，拒绝 HTML、表格公式和空白注入，物理模型单位固定', () => {
  for (const unit of ['m/s²','kg/m^3','μg/m³','N·m','%','°C','Ω','流量','1/s'])
    assert.equal(createPlant({kind:'firstOrder', unit}).sample(0,0).unit, unit);
  for (const unit of ['', ' ', ' kPa', 'p a', 'V\n', '\tPa', 'μ\u200bA', '+1', '-1', '=1', '@SUM', 'a,b',
    '<svg>', '"V"', 'a'.repeat(17), 12, null]) assert.throws(() => createPlant({kind:'firstOrder', unit}), /单位/);
  assert.throws(() => createPlant({kind:'motor', unit:'kPa'}), /单位/);
  for (const bad of [{tauS:0}, {tauS:-1}, {tauS:NaN}, {gain:Infinity}, {offset:null}, {target:-1e7}])
    assert.throws(() => createPlant({kind:'firstOrder', ...bad}));
});

test('负增益一阶过程的回差和 PID 反向控制，运行中切换方向时重置累积量', () => {
  const params = {kind:'firstOrder', gain:-1, offset:1, target:0.25};
  const thermostat = createPlant({...params, mode:'hysteresis'});
  assert.equal(thermostat.sample(0, 3.3).duty, 1);
  assert.equal(thermostat.sample(1430000, 3.3).duty, 0);
  const p = createPlant({...params, mode:'pid'});
  near(p.sample(0, 3.3).duty, 0.75);
  near(p.sample(30e6, 3.3).value, 0.25, 0.001);
  p.update({gain:1, offset:0, target:0.5});
  near(p.sample(30e6, 3.3).duty, 0.25, 0.001);
  near(p.sample(60e6, 3.3).value, 0.5, 0.001);
});

test('跟随实际 NE555 原图输出，采集结果与改动定时网络相关，未影响同次联算', async t => {
  const models = createEnvironment();
  installPassives(models);
  async function run(rb, monitor) {
    const circuit = structuredClone(timer);
    circuit.parts.find(p => p.uid === 'RB').ohms = rb;
    const plant = createPlant({kind:'thermal',supplyV:5});
    let result, cycles = 0, high = false;
    const recorder = monitor ? {
      observe(ps, v, floating) {
        const drive = floating.has('OUT') ? null : v.get('OUT') - v.get('GND');
        result = plant.sample(ps / 1e6, drive);
        if (!high && drive > 2) cycles++;
        high = drive > 2;
      },
    } : undefined;
    const session = await createAssembler({models}).createSession({circuit, firmware:[]}, {recorder});
    t.after(() => session.stop());
    session.advanceTo(25000);
    return { result, cycles, report:session.observe() };
  }
  const a = await run(10000,true), b = await run(22000,true);
  assert.deepEqual(a.report, (await run(10000,false)).report);
  assert.ok(a.cycles>b.cycles && b.cycles>5);
  assert.ok(a.result.value>b.result.value && b.result.value>25);
  assert.equal(a.result.timeUs,25000);
});

test('发热按实际电压平方及导通时间积分，下降沿保留此前热量，浮空则自然冷却', () => {
  const heater = createPlant({kind:'thermal'});
  heater.sample(0,3.3);
  const high = heater.sample(1000000,0);
  near(high.value,25+40*(1-Math.exp(-0.5)));
  near(high.ma,0);
  const cold = heater.sample(2000000,null);
  near(cold.value,25+(high.value-25)*Math.exp(-0.5));
  assert.ok(cold.floating);
  heater.update({ambientC:15});
  near(heater.sample(3000000,1.65).value,15+(cold.value-15)*Math.exp(-0.5));
  near(heater.sample(60000000,1.65).value,25);
});

test('闭环共用确定性仿真时钟，插入额外观测点不改变结果，PI 和 PID 可追踪目标', () => {
  for (const {kind} of plantProfiles) {
    for (const mode of ['pi','pid']) {
      const a = createPlant({kind,mode}), b = createPlant({kind,mode});
      a.sample(0,3.3); b.sample(0,3.3);
      for (let us=97; us<1e6;us+=313) b.sample(us,3.3);
      near(a.sample(1e6,3.3).value,b.sample(1e6,3.3).value,1e-5);
      const settled = a.sample(30e6,3.3);
      near(settled.value,plantDefaults(kind).target,0.001);
      assert.ok(settled.duty>0 && settled.duty<1 && !settled.saturated);
    }
  }
  const p = createPlant({kind:'thermal',mode:'pid',target:130});
  assert.ok(p.sample(0,3.3).saturated);
  assert.ok(p.sample(10e6,3.3).saturated);
  p.update({target:40});
  near(p.sample(35e6,3.3).value,40,0.001);
});

test('开关有上下回差，进入带内保持当前开关状态', () => {
  const thermostat = createPlant({kind:'thermal',mode:'hysteresis',band:1});
  assert.equal(thermostat.sample(0,3.3).duty,1);
  assert.equal(thermostat.sample(1000000,3.3).duty,1);
  assert.equal(thermostat.sample(1100000,3.3).duty,0);
  assert.equal(thermostat.sample(1200000,3.3).duty,0);
  assert.equal(thermostat.sample(1340000,3.3).duty,1);
});

test('电机启动、带载减速、堵转电流、释放再启动与断电滑行', () => {
  const m = createPlant({kind:'motor'});
  const start = m.sample(0,3.3);
  near(start.ma,825);
  const free = m.sample(1e6,3.3);
  assert.ok(free.value>1500 && free.ma<start.ma);
  m.update({loadNm:0.005});
  const loaded = m.sample(2e6,3.3);
  assert.ok(loaded.value<free.value && loaded.ma>free.ma);
  m.update({loadNm:0.02});
  const blocked = m.sample(3e6,3.3);
  assert.ok(blocked.stalled && blocked.value===0);
  near(blocked.ma,start.ma);
  m.update({loadNm:0,stall:true});
  assert.ok(m.sample(4e6,3.3).stalled);
  m.update({stall:false});
  const release = m.sample(5e6,null);
  assert.ok(release.value>0 && !release.stalled && release.ma===0);
  const coast=m.sample(5.1e6,0);
  assert.ok(coast.value<release.value && coast.value>0);
});

test('LED 以导通电流作时间滤波，电阻、阈值和 PWM 占空比均影响亮度', () => {
  function drive(duty, resistanceOhm, volts=3.3) {
    const p=createPlant({kind:'led',resistanceOhm});
    for(let t=0;t<100000;t+=100) {
      p.sample(t,volts);
      p.sample(t+duty*100,0);
    }
    return p.sample(1e5,0);
  }
  near(drive(0.25,150).value,2.5,0.02);
  near(drive(0.75,150).value,7.5,0.02);
  near(drive(0.75,300).value,3.75,0.02);
  near(drive(0.5,150,1.7).value,0);
});

test('温度回授绑定真实 SHT31 输入、限幅、限速并恢复，手动改值或随机模式优先', () => {
  const sensor = new Sht31(sht31, { addr:0x44, pins:{ SDA:0, SCL:1 } });
  const [temp, humidity]=sensor.inputs;
  const initial = temp.value;
  const bind = thermalFeedback(sensor);
  const heater = createPlant({kind:'thermal'},bind);
  heater.sample(0,3.3);
  near(temp.value,25);
  heater.sample(5000,3.3);
  near(temp.value,25);
  near(heater.sample(10000,3.3).value,temp.value);
  assert.equal(humidity.value,humidity.initial);
  bind(140,20000);
  assert.ok(bind.clipped);
  near(temp.value,125);
  bind.restore();
  near(temp.value,initial);
  assert.equal(bind.active,false);
  const again = thermalFeedback(sensor);
  again(42,30000);
  sensor.environment.configure(30001,[{...temp,value:27},humidity]);
  again(30,100000);
  assert.equal(again.active,false);
  again.restore();
  near(temp.value,27);
  const direct = thermalFeedback(sensor);
  direct(18,110000);
  sensor.set('temperature',26);
  direct.restore();
  near(temp.value,26);
  const variation = {periodMs:200,ranges:sensor.inputs.map(({name,min,max})=>({name,min,max}))};
  sensor.environment.configure(110001, sensor.inputs,variation);
  assert.throws(()=>thermalFeedback(sensor),/随机/);
  assert.throws(()=>thermalFeedback(undefined),/温度/);
});

test('拒绝非法配置和时钟倒退，无效补丁不改变原有实验，不同会话无共享状态', () => {
  for (const bad of [null,{}, {kind:'toString'}, {kind:'led',target:-1}, {kind:'motor',loadNm:NaN},
    {kind:'thermal',mode:'open'}, {kind:'thermal',heaterW:Infinity}, {kind:'led',invalid:1}])
    assert.throws(()=>createPlant(bad));
  const a=createPlant({kind:'thermal'}), b=createPlant({kind:'thermal'});
  a.sample(0,3.3);
  assert.throws(()=>a.update({heaterW:0,capacityJPerC:0}));
  assert.throws(()=>a.update({kind:'motor'}));
  assert.ok(a.sample(1e6,3.3).value>30);
  near(b.sample(1e6,3.3).value,25);
  assert.throws(()=>a.sample(42,3.3),/倒退/);
  assert.throws(()=>a.sample(2e6,NaN),/电压/);
  const p=createPlant({kind:'led',mode:'pi'});
  p.sample(0,3.3);
  assert.throws(()=>p.sample(1e12,3.3),/跨度/);
});
