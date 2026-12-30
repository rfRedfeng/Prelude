import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { observeBoard } from './board.mjs';

const root = new URL('../../lab/debug-engines/',import.meta.url);
const file = name => readFileSync(new URL(name,root));
const assets = JSON.parse(file('cube-thermal.assets.json'));
const artwork = [...readFileSync(new URL('../../examples/display/cat/kitten.h',import.meta.url),'utf8')
  .matchAll(/0x([0-9a-f]{2})/gi)].map(m => parseInt(m[1],16));
function column(pixels,i) {
  let result=0;
  for(let y=0;y<8;y++) {
    const n=((i>>7)*8+y)*128+i%128;
    if (pixels[n>>3] & (128>>(n&7))) result|=1<<y;
  }
  return result;
}
export function verify(data) {
  assert.equal(data.stopped,true);
  assert.deepEqual(data.pc,[0x080011a8,0x080002e0]);
  const {frames,pwm,bus} = data;
  assert.ok(bus.scl.volts > 3.2 && bus.sda.volts < 0.02 && bus.sda.drive === null);
  assert.ok(Math.abs(bus.pull.ma + 0.329)<0.001);
  let reads=0,writes=0;
  for(const f of frames) {
    assert.ok(f.reads > reads && f.writes > writes);
    reads=f.reads; writes=f.writes;
    assert.equal(f.clock.hclkHz,8000000);
    const lit = f.value > 28;
    assert.ok(f.log.includes('SHT31 ACK T='+f.value+'.00 C LED='+(lit?'ON':'OFF')));
    assert.ok(f.log.includes('OLED ACK'));
    assert.ok(Math.abs(f.current-(lit?3.5135:0)) < 0.001);
    assert.ok(Math.abs(f.branch.ma-f.resistor.ma)<0.0001);
    assert.ok(Math.abs(f.pin.volts-f.branch.drop-f.resistor.drop)<0.0001);
    assert.equal(f.on,true);
    const cols = Array.from({length:1024},(_,i)=>column(f.pixels,i));
    assert.deepEqual(cols.slice(28),artwork.slice(28,1024));
  }
  assert.notDeepEqual(frames[0].pixels,frames[1].pixels);
  assert.notDeepEqual(frames[1].pixels,frames[2].pixels);
  assert.equal(pwm.length,40);
  assert.equal(pwm.filter(([,v,i])=>v>3 && i>3.5).length,10);
  assert.equal(pwm.filter(([,v,i])=>v<0.01 && i<0.001).length,30);
}
if (!process.env.PRELUDE_CLIENT_SAMPLE) {
  test('F103 · 真实网络驱动 SHT31 与 OLED、回差支路电压电流守恒、TIM3 第二支路', async () => {
    const circuit = JSON.parse(file('cube-thermal.json'));
    verify(await observeBoard(circuit,assets,async name=>file(name)));
  });
  test('F103 · 仅将 SDA 改接到 PB8，SHT31 与 OLED 失去应答，独立 PWM 仍有电流', async () => {
    const circuit = JSON.parse(file('cube-thermal.json'));
    const pins=circuit.parts.find(p=>p.uid==='U1').terminals;
    [pins.PB7,pins.PB8]=[pins.PB8,pins.PB7];
    const {frames,pwm}=await observeBoard(circuit,assets,async name=>file(name));
    for(const f of frames) {
      assert.equal(f.reads,0); assert.equal(f.writes,0); assert.equal(f.on,false);
      assert.ok(f.current<0.001 && f.log.includes('SHT31 NACK') && f.log.includes('OLED NACK'),f.log);
    }
    assert.equal(pwm.filter(row=>row[2]>3.5).length,10);
  });
} else {
  verify(JSON.parse(readFileSync(process.env.PRELUDE_CLIENT_SAMPLE)));
}
