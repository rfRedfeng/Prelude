import assert from 'node:assert/strict';
import test from 'node:test';
import { createEnvironment, installPassives, assembleCircuit } from '../../core/api/index.ts';
import { Network } from '../../core/solver/network.ts';
import { powerSettings } from '../../core/devices/power.ts';

const models = createEnvironment();
installPassives(models);
const part = (uid,profile,terminals,options={}) => ({uid,ref:uid,profile,terminals,version:1,...options});
const source = (power={},VBUS='5V',profile='prelude.dc') => part('J1',profile,{VBUS,GND:'GND'},{power});
const r = (ohms,P='3V3') => part('R1','generic.resistor',{P,N:'GND'},{ohms});
const chip = (profile='ams.ams1117-33', IN='5V', OUT='3V3') => part('U1',profile,{IN,OUT,GND:'GND'});
const near = (value,expected,tolerance=.001) => assert.ok(Number.isFinite(value) && Math.abs(value-expected)<tolerance, value+' vs '+expected);
function setup(...parts) {
  const { board, electrical } = assembleCircuit({version:1,supply:{power:'3V3',ground:'GND',volts:3.3},omitted:[],parts},models);
  const n = new Network(board,electrical,100);
  let time=0, contacts = new Set();
  const drive = (...list) => { contacts=new Set(list); n.drive([],contacts,time); };
  drive(...parts.filter(p=>p.power?.enabled).map(p=>p.uid));
  return {
    n, drive,
    set(uid,name,value) { n.setPower(uid,name,value); n.drive([],contacts,time); },
    v:(key='3V3')=>n.voltage(key,'GND'),
    read:(uid='U1')=>n.measurements().find(x=>x.uid===uid),
    step(us) {
      const end = time + Math.round(us*100);
      while (time < end) { assert.ok(n.next>time); time=Math.min(n.next,end); n.advance(time); }
    },
  };
}

test('仅网络不供电，显式入口不受 3V3 与 5V 默认值托底，旧图继续使用固定电源', () => {
  near(setup(r(330)).v(),3.3);
  const fixed=setup(chip(),r(330));
  near(fixed.v(),3.3); near(fixed.read().ma,10,0.01);
  near(fixed.read().watts,0.042,0.0001);
  near(setup(part('F1','prelude.net',{NET:'3V3'}),r(330)).v(),0);
  const b=setup(part('F1','prelude.rail',{NET:'3V3'},{power:{volts:3.3}}),r(330));
  near(b.v(),0); b.drive('F1'); near(b.v(),3.299);
  b.drive(); near(b.v(),0);
});

test('USB-C 手动插拔与 AMS1117 输出电容放电，支路电流及功耗守恒', () => {
  const b=setup(source({},'5V','prelude.usb-c'),chip(),r(330),part('C1','generic.capacitor',{P:'3V3',N:'GND'},{farads:22e-6}));
  near(b.v(),0); b.drive('J1'); b.step(2000);
  const reg=b.read(), supply=b.read('J1');
  near(reg.vout,3.30); near(reg.ma,10,0.005); near(-supply.ma,reg.ma+5,0.001);
  near(reg.watts,(-supply.drop*supply.ma-reg.vout*reg.ma)/1000,0.00001);
  assert.equal(reg.status,'稳压');
  b.drive(); b.step(1000); assert.ok(b.v()>2.8 && b.v()<3);
  b.step(50000); assert.ok(b.v()<0.02);
  b.drive('J1'); b.step(2000); near(b.v(),3.3);
  assert.throws(()=>b.set('J1','volts',7),/USB-C/);
});

test('限流、压差不足、芯片自身限流和过流锁断的恢复路径', () => {
  const b=setup(source({enabled:true,limitMa:100}),chip(),r(10));
  near(b.v(),0.95); near(b.read('J1').ma,-100);
  b.set('J1','limitMa',500); assert.ok(b.v()>3.27);
  const low=setup(source({enabled:true,volts:3.6}),chip(),r(330));
  assert.equal(low.read().status,'压差不足'); near(low.v(),2.795,0.003);
  const heavy=setup(source({enabled:true,limitMa:3000}),chip(),r(1));
  assert.equal(heavy.read().status,'限流'); near(heavy.v(),1.1);
  const tripped=setup(source({enabled:true,limitMa:100,trip:true}),r(10,'5V'));
  near(tripped.v('5V'),0); assert.match(tripped.read('J1').path,/过流保护/);
  tripped.set('J1','limitMa',1000); near(tripped.v('5V'),0);
  tripped.drive(); tripped.drive('J1'); near(tripped.v('5V'),4.9505);
});

test('芯片实际脚序、级联 L7805 到 LM1117 和热保护回差', () => {
  const upper=chip('st.l7805cv','VIN','5V'); upper.uid=upper.ref='U2';
  const b=setup(source({enabled:true,volts:9},'VIN'),chip('ti.lm1117-33'),upper,r(330));
  near(b.v('5V'),5); near(b.v(),3.3); near(-b.read('J1').ma,23,0.01);
  for(const id of ['ams.ams1117-50','ti.lm1117-50']){
    const c=setup(source({enabled:true,volts:9},'VIN'),chip(id,'VIN','5V'),r(330,'5V'));
    near(c.v('5V'),5);
  }
  const hot=setup(source({enabled:true,volts:12}),chip(),r(11));
  hot.step(11500000);
  assert.equal(hot.read().status,'热保护'); near(hot.v(),0);
  hot.set('J1','volts',5); hot.step(4000000);
  assert.equal(hot.read().status,'稳压'); assert.ok(hot.read().temperatureC<140);
});

test('电子负载 CC、CR、CP 动态调节与断开', () => {
  for(const [mode,value,ma] of [['CC',100,100],['CR',50,99.8],['CP',0.5,100.2]]){
    const b=setup(source({enabled:true}),part('EL1','prelude.load',{P:'5V',GND:'GND'},{power:{mode,value}}));
    near(b.v('5V'),5); b.drive('J1','EL1'); near(b.read('EL1').ma,ma,0.02);
    b.set('EL1','value',value*2);
    assert.ok(mode==='CR'?b.read('EL1').ma<51:b.read('EL1').ma>=199.9);
    b.drive('J1'); near(b.read('EL1').ma,0);
  }
});

test('入口斜坡、纹波及精细步长按同一时钟推进', () => {
  const b=setup(source({enabled:true,riseUs:1000,rippleMv:100,precision:true}),r(10000,'5V'));
  near(b.v('5V'),0); assert.ok(b.n.next<=25);
  b.step(500); near(b.v('5V'),2.5);
  b.step(750); near(b.v('5V'),5.1); b.step(500); near(b.v('5V'),4.9);
});

test('不接受重复电源、反接、错误参数或超出上限的稳压输入', () => {
  const dup=source(); dup.uid=dup.ref='J2';
  assert.throws(()=>setup(source(),dup,r(330,'5V')),/重复电源/);
  assert.throws(()=>setup(source({},'GND'),r(330)),/短路/);
  assert.throws(()=>setup(source({volts:20}),chip(),r(330)),/上限/);
  for(const bad of [{limitMa:0},{enabled:1},{volts:NaN},{foo:1},{rippleMv:1500}])
    assert.throws(()=>powerSettings('prelude.dc',bad));
  assert.throws(()=>powerSettings('prelude.load',{mode:'CP',value:-1}),/value/);
});

test('可插拔电源驱动运放跟随器和 NE555，上电、掉电及供电支路回流', () => {
  const amp=part('A1','generic.opamp',{INP:'3V3',INN:'OUT',VCC:'VIN',GND:'GND',OUT:'OUT'});
  const a=setup(source({},'VIN'),amp,r(1000,'OUT'));
  near(a.v('OUT'),0);
  a.drive('J1'); near(a.v('OUT'),3.3); near(-a.read('J1').ma,3.3);
  a.drive(); near(a.v('OUT'),0);
  const timer=part('T1','ti.ne555',{GND:'GND',VCC:'5V',RESET:'5V',TRIG:'GND',THRES:'GND',OUT:'OUT',CONT:'CTL',DISCH:'DS'});
  const b=setup(source(),timer,r(1000,'OUT'));
  near(b.v('OUT'),0); b.drive('J1'); assert.ok(b.v('OUT')>3.5);
  b.drive(); near(b.v('OUT'),0);
});
