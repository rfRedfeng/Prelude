import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fromBoard } from '../../adapters/lceda/circuit/index.ts';
import { createAssembler, createAssetReader, createEnvironment, installPassives } from '../../core/api/index.ts';
import { convert } from '../../extension/src/board.ts';
import { defaults } from '../../extension/src/circuit.ts';
import { targets } from '../../extension/src/firmware.ts';
import { createTimedRuntime } from '../../extension/src/timed-runtime.ts';
import { legacyEnvironment } from '../../kernel/sdk.ts';
import { hardware, installF103 } from '../../kernel/stm32f1/hal/index.ts';

const read = path => readFile(new URL('../../' + path, import.meta.url));
const { resources } = JSON.parse(await read('examples/baseline/versions.json'));
const paths = { 'button.bin': 'button.bin', 'stm32f103.wasm': 'hal/stm32f103.wasm' };
const asset = createAssetReader(
  Object.entries(paths).map(([id, path]) => ({ id, sha256: resources[path] })),
  id => read('lab/stm32-f1/' + paths[id]),
);
if (!legacyEnvironment.registry.list('device').includes(hardware().device.id)) installF103();
const engine = hardware().backend.engine.id;

// SW1 normally pulls KEY high. SW2 grounds KEY through its secondary pins
// and a zero-ohm jumper. SW3 alone would short an alias of the supply.
const { symbols, components, wires } = JSON.parse(await read('examples/baseline/circuits/button.json'));
function add(template, uid, nets) {
  const symbol = symbols.find(s => s.uid === template);
  symbols.push({ ...structuredClone(symbol), uid, id: 'symbol-' + uid, ref: uid });
  const part = components[uid] = structuredClone(components[template]);
  part.props.Designator = uid;
  nets.forEach((net, i) => { part.pinInfoMap[i + 1].net = net; });
}
add('SW1', 'SW2', ['', 'KEY', '', 'RETURN']);
add('SW1', 'SW3', ['+3.3V', '', 'GND', '']);
add('R2', 'R0', ['RETURN', 'GND']);
components.R0.props.Value = '0';
const board = convert(symbols, components, wires);
board.pinSimulation = true;

function exercise(set, sample) {
  const short = { name: 'CircuitError', code: 'supply_short' };
  assert.throws(() => set('SW3', true), short);
  assert.equal(sample(40), 0);
  set('SW1', true);
  assert.ok(sample(80) > 3.5);
  assert.throws(() => set('SW2', true), short);
  assert.ok(sample(120) > 3.5, '先前的 SW1 闭合状态应保留');
  set('SW1', false);
  set('SW2', true);
  assert.throws(() => set('SW1', true), short);
  assert.equal(sample(160), 0);
  set('SW2', false);
  set('SW1', true);
  assert.ok(sample(200) > 3.5, '解除冲突后可继续使用同一会话');
}

test('独立装配器拒绝直接短路和组合短路，异常后保持原接线', async t => {
  const models = createEnvironment();
  installPassives(models);
  installF103(models);
  const { circuit } = fromBoard(board, legacyEnvironment);
  const firmware = [{ uid: 'U1', target: 'stm32f103c8', engine, asset: 'button.bin' }];
  const session = await createAssembler({ models }).createSession({ circuit, firmware, asset });
  t.after(session.stop);
  exercise(
    (uid, value) => session.setInput({ uid, name: 'closed', value }),
    us => {
      session.advanceTo(us);
      return session.observe().currentsMA.D1;
    },
  );
});

test('插件触片事件沿用同一检查，拒绝时还原触片模型和窗口状态', async t => {
  const image = targets.bind(board.mcu, 'button.bin', await asset('button.bin'));
  const sim = await createTimedRuntime({
    board, image, asset, electrical: defaults(), inputs: new Map(), engines: new Map([['U1', engine]]),
  });
  t.after(() => { try { sim.engine.stop(); } finally { sim.cpu.free(); } });
  exercise(
    (uid, value) => {
      const before = new Set(sim.closed);
      assert.notEqual(before.has(uid), value);
      try { sim.toggle(uid); }
      catch (error) {
        assert.deepEqual(sim.closed, before);
        const state = sim.contacts.get(uid).transact({ action: 'Checked', value: before.has(uid) });
        assert.equal(state.changed, false, '触片模型仍应处于操作前的状态');
        throw error;
      }
    },
    us => {
      sim.engine.runUntil(sim, us * sim.cpu.cycles_per_us());
      return sim.state.currents.get('D1');
    },
  );
});

test('F103 HAL 供电入口掉电冻结，恢复后重新执行按键固件', async t => {
  const circuit=JSON.parse(await read('core/circuit/examples/button.json'));
  circuit.parts.push({uid:'J1',ref:'J1',profile:'prelude.rail',version:1,terminals:{NET:'3V3'},power:{volts:3.3}});
  const models=createEnvironment();
  installPassives(models);
  installF103(models);
  const s=await createAssembler({models}).createSession({circuit,firmware:[{uid:'U1',target:'stm32f103c8',engine,asset:'button.bin'}],asset});
  t.after(()=>s.stop());
  const tick=us=>{s.advanceTo(us);return s.observe().currentsMA.D1;};
  const toggle=value=>s.setInput({uid:'J1',name:'closed',value});
  s.setInput({uid:'SW1',name:'closed',value:true});
  assert.equal(tick(100),0);
  toggle(true);
  assert.ok(tick(400)>3.5);
  toggle(false);
  assert.equal(tick(800),0);
  toggle(true);
  assert.ok(tick(1000)>3.5);
});
