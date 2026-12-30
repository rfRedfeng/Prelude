import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fromBoard } from '../../adapters/lceda/circuit/index.ts';
import { experiment } from '../../cli/input.mjs';
import { bindingState, compileBindings } from '../../extension/src/bindings.ts';
import { defaults } from '../../extension/src/circuit.ts';
import { targets } from '../../extension/src/firmware.ts';
import { telemetry } from '../../extension/src/monitor.ts';
import { Observation } from '../../extension/src/observation.ts';
import { definition } from '../../extension/src/registry.ts';
import { createTimedRuntime } from '../../extension/src/timed-runtime.ts';
import { legacyEnvironment } from '../../kernel/sdk.ts';
import { hardware, installF103 } from '../../kernel/stm32f1/hal/index.ts';

// As in the plugin watch tests, supply the integrated build's virtual import.
const hooks = registerHooks({
  resolve(id, context, next) {
    if (id === 'simulide-original')
      return { url: 'data:text/javascript,export default function(){}', shortCircuit: true };
    return next(id, context);
  },
});
const { PanelChannel } = await import('../../extension/src/panel-channel.ts').finally(() => hooks.deregister());
if (!legacyEnvironment.registry.list('device').includes(hardware().device.id)) installF103();

const circuit = JSON.parse(readFileSync(new URL('../../examples/display/circuit.json', import.meta.url)));
const lab = new URL('../../lab/display/', import.meta.url);
const manifest = new URL('screens.assets.json', lab);
const capture = new URL('panels.json', lab);

// Two generic 4-pin symbols with different contact orders and no part numbers.
// Explicit logical-to-physical mappings must survive both EDA binding and export.
const headers = {
  U2: { SDA: '1', VCC: '2', GND: '3', SCL: '4' },
  U3: { SCL: '1', GND: '2', SDA: '3', VCC: '4' },
};

function schematic() {
  const raw = { components: {}, symbols: [], wires: [] };
  const choices = {};
  for (const { uid, ref, profile, terminals, ohms } of circuit.parts) {
    const spec = definition(profile);
    const header = headers[uid];
    const props = { Designator: ref, 'Manufacturer Part': header ? 'Header 1x4' : spec.match.mpn };
    if (ohms) props.Value = String(ohms);
    const pinInfoMap = {};
    const pins = {};
    for (const pin of spec.pins) {
      const number = header ? header[pin.role] : pin.number;
      pins[pin.number] = number;
      pinInfoMap[number] = { number, name: header ? 'P' + number : pin.label, net: terminals[pin.role] ?? '' };
    }
    choices[uid] = { profile, pins };
    const x = raw.symbols.length * 200;
    raw.symbols.push({ id: 'symbol-' + uid, uid, ref, x, y: 0, rotation: 0, mirror: false,
      pins: Object.keys(pinInfoMap).map(number => ({ number, x, y: 10 * Number(number) })) });
    raw.components[uid] = { props, pinInfoMap };
  }
  return { raw, choices };
}

test('原图两个四针排座必须手动绑定，按实际脚号还原两种屏幕的接线', () => {
  const { raw, choices } = schematic();
  for (const [manual, origin] of [[{}, 'unbound'], [choices, 'manual']]) {
    const { rows, models } = bindingState(raw, manual);
    for (const uid of Object.keys(headers)) {
      assert.equal(rows.find(row => row.uid === uid).origin, origin);
      const model = models.find(m => m.id === choices[uid].profile);
      assert.equal(model.category, 'display');
      assert.equal(model.pins.length, 4);
      assert.ok(model.pins.every(pin => !pin.optional));
    }
  }
  const { circuit: restored, sources } = fromBoard(compileBindings(raw, choices), legacyEnvironment);
  assert.deepEqual(restored, circuit);
  for (const [uid, order] of Object.entries(headers)) assert.deepEqual(sources.get(uid).physical, order);
  delete choices.U2.pins[1];
  assert.throws(() => compileBindings(raw, choices), /U2.*缺少必需引脚/);
});

// Only the editor's window service and message bus are simulated. The real
// binding, F103 runtime, peripheral devices and PanelChannel supply all frames.
function host(t) {
  let sample;
  const previous = globalThis.eda;
  t.after(() => { globalThis.eda = previous; });
  globalThis.eda = {
    sys_Window: { getViewportSize: () => ({ width: 1440, height: 900 }) },
    sys_IFrame: {
      isIFrameAlreadyExist: () => false,
      openIFrame(path) {
        assert.equal(path, '/iframe/firmware.html');
        return true;
      },
      closeIFrame() {},
    },
    sys_MessageBus: { publish(topic, data) {
      assert.equal(topic, telemetry);
      sample = JSON.parse(JSON.stringify(data));
    } },
  };
  return () => sample;
}

test('插件 F103 固件驱动两块屏，按键前后分别打开原有器件面板并核对可见像素', async t => {
  if (!existsSync(manifest)) return t.skip('先运行 bash examples/display/build.sh');
  const { raw, choices } = schematic();
  const board = compileBindings(raw, choices);
  board.pinSimulation = true;
  const assets = JSON.parse(readFileSync(manifest));
  const { asset, firmware: [{ uid, engine, asset: file }] } = experiment({ circuit, assets }, fileURLToPath(lab));
  const image = targets.bind(board.mcu, file, await asset(file));
  const electrical = defaults();
  const sim = await createTimedRuntime({
    board, image, asset, engines: new Map([[uid, engine]]), electrical, inputs: new Map(),
  });
  t.after(() => {
    try { sim.engine.stop(); } finally { sim.cpu.free(); }
  });
  const read = host(t);
  const history = new Observation();
  history.bind(board, board, true);
  history.start(file, []);
  const state = {
    sim, prepared: board, image, images: new Map([[uid, image]]), settings: new Map(), variations: new Map(),
    electrical, standalone: false, acceptance: false, paused: false, busy: false, wiringEdited: false,
    hostActive: false, stalled: false,
  };
  const panel = new PanelChannel(history, () => state);
  const panels = { oled: [], lcd: [] };
  sim.engine.runInterval(sim, 0, false);
  for (const pressed of [false, true]) {
    if (pressed) sim.toggle('SW1');
    const end = sim.cpu.cycles() + 600000 * sim.cpu.cycles_per_us();
    while (sim.cpu.cycles() < end) {
      const before = sim.cpu.cycles();
      sim.engine.runInterval(sim, (end - before) / sim.cpu.cycles_per_us() / sim.engine.stepUs, false);
      assert.ok(sim.cpu.cycles() > before);
      assert.ok(!sim.cpu.fault, sim.cpu.fault);
    }
    history.sample(sim);
    for (const [kind, id] of [['oled', 'U2'], ['lcd', 'U3']]) {
      history.select(id);
      assert.ok(await panel.show(id));
      const data = read();
      assert.deepEqual(data.panels, [id]);
      const owner = data.devices.find(item => item.uid === id);
      assert.equal(owner.category, 'display');
      for (const [role, pad] of [['SDA', 'PB7'], ['SCL', 'PB6']])
        assert.ok(owner.route.some(line => line.startsWith(id + '.' + headers[id][role] + ' ' + role) && line.endsWith(pad)));
      assert.equal(data.switches.find(item => item.uid === 'SW1').closed, pressed);
      assert.equal(data.pins.find(p => p.io === 0).high, pressed);
      for (const io of [5, 6]) assert.equal(data.pins.find(p => p.io === io).high, true);
      assert.equal(data.displays.length, 1);
      const [frame] = data.displays;
      assert.deepEqual([frame.uid, frame.kind, frame.on], [id, kind, true]);
      assert.equal(frame.pixels.length, Math.ceil(frame.width / 8) * frame.height);
      assert.ok(frame.pixels.some(Boolean));
      assert.ok(frame.writes > 0 && frame.transactions > 0);
      if (kind === 'lcd') {
        assert.deepEqual(frame.lines, ['STM32F103  READY', pressed ? 'PA0 HIGH   #0001' : 'PA0 LOW    #0000']);
        assert.equal(frame.backlight, true);
      } else {
        // Read the slider's left and right positions directly from the bitmap.
        const dot = x => !!(frame.pixels[42 * 16 + (x >> 3)] & (128 >> (x & 7)));
        assert.deepEqual([dot(95), dot(110)], [!pressed, pressed]);
      }
      panels[kind].push(data);
      state.wiringEdited = true;
      panel.publish();
      assert.deepEqual(read().displays, []);
      state.wiringEdited = false;
      await panel.close();
    }
  }
  for (const [before, after] of Object.values(panels)) {
    assert.ok(after.displays[0].writes > before.displays[0].writes);
    assert.notDeepEqual(before.displays[0].pixels, after.displays[0].pixels);
  }
  // Opening a processor never opts into displays. A user can explicitly
  // subscribe to one screen and withdraw that selection again.
  history.select(uid);
  assert.ok(await panel.show(uid));
  assert.deepEqual(read().displays, []);
  panel.receive({ type: 'watch', slot: 0, uid, targets: ['U2'] });
  assert.deepEqual(read().displays, panels.oled.at(-1).displays);
  panel.receive({ type: 'watch', slot: 0, uid, targets: [] });
  assert.deepEqual(read().displays, []);
  await panel.close();
  writeFileSync(capture, JSON.stringify(panels) + '\n');
});
