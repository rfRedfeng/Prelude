import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { convert } from '../../src/board.ts';
import { defaults, solve } from '../../src/circuit.ts';
import { intensity } from '../../src/devices.ts';
import { Observation } from '../../src/observation.ts';
import { branchReadings } from '../../src/readings.ts';
import { definition, register, registry } from '../../src/registry.ts';
import { Network } from '../../src/signals/network.ts';
import { fixture, pin, symbols } from './fixture.mjs';

// Only the integrated build provides this virtual module. No editor instance
// or clock is started by these tests.
const hooks = registerHooks({
	resolve(id, context, next) {
		if (id === 'simulide-original')
			return { url: 'data:text/javascript,export default function(){}', shortCircuit: true };
		return next(id, context);
	},
});
const { PanelChannel } = await import('../../src/panel-channel.ts').finally(() => hooks.deregister());

function setup(t, second = false) {
	const page = fixture();
	// D7 is an independent power indicator. D3's anode has no DC reference.
	pin(page, 'R1', 2).net = '3V3';
	const board = convert(symbols(page), page.components, []);
	board.pinSimulation = true;
	if (second) {
		const part = { ...board.mcu, uid: 'other', ref: 'U10' };
		board.parts.push(part);
		board.controllers.push({ part, gpio: new Map(board.gpio) });
	}
	const history = new Observation();
	history.bind(board, board);
	const electrical = defaults();
	const state = { prepared: board, images: new Map(), variations: new Map(), settings: new Map(), electrical };
	const panel = new PanelChannel(history, () => state);
	panel.slots = board.controllers.map(c => c.part.uid);
	const original = globalThis.eda;
	t.after(() => {
		globalThis.eda = original;
	});
	let last;
	globalThis.eda = { sys_MessageBus: { publish(_name, sample) {
		last = sample;
	} } };
	const watch = (slot, targets, uid = panel.slots[slot]) => panel.receive({ type: 'watch', slot, uid, targets });
	function start() {
		const network = new Network(board, electrical);
		network.drive([], new Set(), 0);
		for (const { part } of board.controllers)
			state.images.set(part.uid, { name: 'test.bin' });
		state.sim = {
			board,
			state: solve(board, new Set(), 0, 0, electrical),
			engine: network,
			cpu: { cycles: () => 100, cycles_per_us: () => 10 },
			closed: new Set(),
			console: { snapshot: () => ({ lines: [], dropped: 0 }) },
		};
		panel.publish();
	}
	return { state, panel, watch, start, read: () => last };
}

test('未选中时不订阅电源灯，支路功率只取当前采样，浮空和停机保留未知值', (t) => {
	const { panel, watch, read, start, state } = setup(t);
	const [owner] = panel.slots;
	const led = 'instance-D7';
	const load = 'instance-R1';
	watch(0, [load]);
	assert.deepEqual(read().watches[owner], [load]);
	assert.equal(read().loads.find(p => p.uid === load).mw, null);
	assert.deepEqual(read().branches, []);
	start();
	assert.deepEqual(read().switches, [{ uid: 'instance-K1', ref: 'K1', closed: false }]);
	assert.deepEqual(read().branches, []);
	const power = read().loads.find(p => p.uid === load);
	assert.ok(power.mw > 0);
	assert.equal(power.mw, power.ma * power.drop);
	watch(0, [load, led]);
	assert.deepEqual(read().branches.map(b => b.uid), [led]);
	const [sample] = read().branches;
	assert.ok(sample.ma > 0);
	assert.equal(sample.ma, read().leds.find(p => p.uid === led).ma);
	assert.equal(sample.mw, sample.ma * sample.drop);
	// An independently opened part panel still receives its own measurements.
	panel.slots.push('instance-D3');
	watch(0, []);
	assert.equal(read().branches.length, 1);
	assert.deepEqual(read().branches[0], { uid: 'instance-D3', ref: 'D3', path: 'A → K', drop: null, ma: null, mw: null });
	assert.equal(read().us, 10);
	state.sim = undefined;
	panel.publish();
	assert.equal(read().loads.find(p => p.uid === load).mw, null);
	assert.deepEqual(read().branches, []);
});

test('主控独立选择，拒绝越槽、主控、重复、无效目标和过期请求，图页失效清空', async (t) => {
	const { panel, watch, read, start, state } = setup(t, true);
	const [first, second] = panel.slots;
	const lamp = 'instance-D7';
	const load = 'instance-R2';
	start();
	assert.deepEqual(read().watches, {});
	watch(0, [lamp]);
	watch(1, [load]);
	watch(0, [], second);
	watch(0.5, [], first);
	for (const targets of [[first], [second], [load, 'stale'], [load, load], [null], null, 'bad'])
		watch(0, targets);
	panel.publish();
	assert.deepEqual(read().watches, { [first]: [lamp], [second]: [load] });
	assert.deepEqual(read().branches.map(b => b.uid), [lamp]);
	state.wiringEdited = true;
	panel.publish();
	assert.deepEqual(read().watches, {});
	assert.deepEqual(read().branches, []);
	assert.ok(read().loads.every(p => p.mw === null));
	watch(0, [lamp]);
	state.wiringEdited = false;
	panel.publish();
	assert.deepEqual(read().watches, {});
	watch(0, [lamp]);
	await panel.close();
	panel.slots = [first];
	panel.publish();
	assert.deepEqual(read().watches, {});
});

test('功率保留放电方向，未选择器件不请求求解器测量', () => {
	const sim = { engine: { measurements: () => [{ uid: 'C1', path: '1 → 2', drop: 1.5, ma: -2 }] } };
	assert.equal(branchReadings(sim, new Set(['C1']))[0].mw, -3);
	sim.engine.measurements = () => assert.fail('多余测量');
	assert.deepEqual(branchReadings(sim, new Set()), []);
});

test('灯体和面板由实例绑定的驱动决定亮度，不按固定电流判定', (t) => {
	const { state, panel, start, read } = setup(t);
	const [lamp] = state.prepared.leds;
	const profile = 'test.watch.indicator';
	const driver = 'display.test.watch';
	registry.registerDriver(driver, () => ({
		transact: ({ currentMA }) => ({ brightness: currentMA >= 4 ? 17 : 0 }),
	}));
	register({
		...definition(lamp.profile),
		id: profile,
		driver,
		match: { manufacturer: 'Test', mpn: 'watch-indicator', footprint: '2-pin' },
	});
	lamp.profile = profile;
	start();
	const sample = read().leds.find(p => p.uid === lamp.uid);
	assert.ok(sample.ma > 3 && sample.ma < 4);
	assert.ok(intensity(sample.ma) > 0);
	assert.equal(intensity(sample.ma, lamp), 0);
	assert.equal(sample.brightness, 0);
	assert.equal(sample.lit, false);
	state.sim.state.currents.set(lamp.uid, 5);
	panel.publish();
	assert.equal(read().leds.find(p => p.uid === lamp.uid).brightness, 17);
	assert.equal(intensity(5, lamp), 17);
	assert.throws(() => intensity(5, { ...lamp, profile: 'unregistered' }), /未注册/);
});
