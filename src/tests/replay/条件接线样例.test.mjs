import {traceGraph} from './条件接线样例.mjs';
import assert from 'node:assert/strict';

const part = (kind,ref,nets,extra={}) => ({
  kind,ref,pins:Object.fromEntries(nets.map((n,i)=>[i+1,n])),fit:true,...extra
});
const r = (value,fit=true) => part('resistor','R0',['a','b'],{value,fit});
for(const value of ['0Ω','0R','0.0 ohm']) assert.deepEqual(traceGraph([r(value)]).path('a','b'),['R0[1-2]']);
for(const value of ['','499Ω','0.1Ω','0R1','0Ω NC','15kΩ','4.7kΩ',null])
  assert.equal(traceGraph([r(value)]).path('a','b'), null);
assert.equal(traceGraph([r('0Ω',false)]).path('a','b'),null);
const unsure=traceGraph([r('0Ω',null)]);
assert.deepEqual(unsure.pending,['R0']);
assert.equal(unsure.path('a','b'),null);
const bridge = state => part('jumper3','JP1',['b','c','d'],{state});
const sw = state => part('spst','S1',['d','e'],{state});
const chain = (state,contact) => traceGraph([r('0Ω'),bridge(state),sw(contact)]);
assert.deepEqual(chain('12','closed').path('a','c'), ['R0[1-2]','JP1[1-2]']);
assert.equal(chain('12','closed').path('a','e'), null);
assert.equal(chain('23','open').path('a','c'), null);
assert.equal(chain('23','open').path('c','e'), null);
assert.deepEqual(chain('23','closed').path('e','c'),['S1[1-2]','JP1[2-3]']);
assert.deepEqual(chain('unknown','unknown').pending,['JP1','S1']);
const push = (state,pins) => traceGraph([part('tsa016','SW1',pins,{state})]);
for(const pins of [['pull','io','gnd','gnd'],['gnd','gnd','','io']]){
  assert.equal(push('released',pins).path('io','gnd'),null);
  assert.ok(push('pressed',pins).path('io','gnd'));
  assert.equal(push('released',pins).path('',''),null);
}
assert.deepEqual(push('released',['pull','io','gnd','gnd']).path('pull','io'),['SW1[1-2]']);
const cyclic=traceGraph([r('0Ω'),bridge('12'),part('spst','S2',['c','a'],{state:'closed'})]);
assert.equal(cyclic.path('a','x'),null);
assert.deepEqual(cyclic.path('a','c'),['S2[1-2]']);
console.log('零欧、未知装配、非零阻值、三针跳帽、开关、四脚触点、空网和环路断言通过');
