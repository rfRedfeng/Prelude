import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { contacts } from './原生触点回放.mjs';
const row = { uid: 'a', channel: 'Switch-6', checked: false };
const update = { updateCirID: row.channel, attrInput: 'Checked', updateValueStr: true };

test('选中不导通，绝对值幂等，停机会使旧映射失效', () => {
  const sim = {
    board: { switches: [row] },
    closed: new Set(),
    toggle(uid) {
      if (!this.closed.delete(uid)) this.closed.add(uid);
    },
  };
  assert.throws(() => contacts(sim, []));
  const on = contacts(sim, [row]);
  assert.equal(on('selected'), false);
  assert.equal(on('COMPONENT_UPDATE', update), true);
  assert.equal(on('COMPONENT_UPDATE', update), false);
  assert.ok(sim.closed.has(row.uid));
  assert.throws(() => on('COMPONENT_UPDATE', { ...update, updateValueStr: 'false' }));
  on('SESSION_STOP');
  assert.throws(() => on('COMPONENT_UPDATE', update));
  contacts(sim, [row]);
  assert.equal(sim.closed.size, 0);
});

if (process.env.COSIM_CONTACTS)
  test('在独立 CPU 实例中回放已核实通道的事件，检查实际 GPIO 和支路电流', async () => {
    const { convert } = await import('../../extension/src/board.ts');
    const { Simulation } = await import('../../extension/src/session.ts');
    const { snapshot, symbols } = await import('../../extension/build/tests/fixture.mjs');
    const { default: init, WasmEmulator } = await import('../../lab/spice-mcu/emu/esp_emu.js');
    await init({ module_or_path: readFileSync('lab/spice-mcu/emu/esp_emu_bg.wasm') });
    const page = snapshot();
    const board = convert(
      symbols(page),
      page.components,
      page.wires.map(([line, net]) => ({ line, net })),
    );
    const firmware = readFileSync('lab/spice-mcu/leds.bin');
    for (const session of JSON.parse(readFileSync(process.env.COSIM_CONTACTS))) {
      const cpu = new WasmEmulator('esp32c3');
      try {
        const sim = new Simulation(board, cpu, firmware);
        const on = contacts(
          sim,
          session.channels.map((m) => ({ ...m, uid: board.switches.find((s) => s.ref === m.ref).uid })),
        );
        function verify(expected) {
          sim.advance();
          const lit = [...sim.state.currents.values()].filter((ma) => ma > 0.05);
          assert.equal(sim.state.levels.get(0), expected);
          assert.equal(lit.length, Number(expected));
          assert.equal(Boolean(sim.out & 0xf0), expected);
          console.log('IO0', Number(expected), '点亮数', lit.length, 'mA', (lit[0] ?? 0).toFixed(3));
        }
        verify(session.initial);
        for (const { type, data, expected } of session.events) {
          on(type, data);
          verify(expected);
        }
      } finally {
        cpu.free();
      }
    }
  });

test('轻触键保持按下和释放，重复事件不反转', () => {
  const sim = {
    board: { switches: [row] },
    closed: new Set(),
    toggle(uid) {
      if (!this.closed.delete(uid)) this.closed.add(uid);
    },
  };
  const handler = contacts(sim, [{ ...row, channel: 'Push-10' }]);
  const action = (attrInput) => handler('COMPONENT_UPDATE', { updateCirID: 'Push-10', attrInput });
  assert.equal(action('Down'), true);
  assert.equal(action('Down'), false);
  assert.ok(sim.closed.has(row.uid));
  assert.equal(action('Up'), true);
  assert.equal(action('Up'), false);
  assert.equal(sim.closed.size, 0);
});

if (process.env.COSIM_PUSH === '1')
  test('独立仿真 Wasm 实测 Push 动作对灯支路的影响', async () => {
    const { default: init } = await import('../../lab/sheet/sim.mjs');
    const engine = await init({
      wasmBinary: readFileSync('lab/sheet/sim.wasm'),
      print: () => {},
      printErr: () => {},
    });
    const xml = readFileSync('lab/sheet/example.sim', 'utf8').replaceAll('Switch', 'Push');
    assert.equal(
      engine.ccall('loadCircuitFromFile', 'number', ['string', 'string'], ['circuit.sim', xml]),
      0,
    );
    engine._startSimulation();
    try {
      const levels = [];
      for (const action of [null, 'Down', 'Down', 'Up', 'Up']) {
        if (action)
          assert.equal(
            engine.ccall(
              'updateCircuitData',
              'number',
              ['string', 'string', 'string'],
              ['Push-5', action, String(action === 'Down')],
            ),
            1,
          );
        for (let i = 0; i < 20; i++) engine._stepSimulation();
        const frame = JSON.parse(engine.ccall('getSimulationData', 'string', [], []));
        levels.push(Number(frame['Led-3'].at(-1)[1]));
      }
      assert.deepEqual(
        levels.map((v) => v > 0),
        [false, true, true, false, false],
      );
      console.log('轻触动作亮度', levels);
    } finally {
      engine._stopSimulation();
    }
  });
