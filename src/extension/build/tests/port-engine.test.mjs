import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { measuredPins, meterKind } from '../../src/meters.ts';
import { bindPorts, PortEngine } from '../../src/port-engine.ts';
import { body } from '../../src/registry.ts';

const xml = [
	'<circuit reaStep="10000000">',
	'<item itemtype="Probe" CircId="Probe-1" voltMes="Resistor-19-rPin"/>',
	'<item itemtype="Resistor" CircId="Resistor-19" Resistance="10000 Ω"/>',
	'<item itemtype="Connector" uid="Connector-28" startpinid="Wire-4-lPin" endpinid="Resistor-19-rPin"/>',
].join('\n');
const board = {
	gpio: new Map([[3, 'wire-0']]),
	switches: [],
	wires: [{ line: [0, 10, 10, 10] }],
	resistors: [{ uid: 'a', ohms: 10000, nets: ['', '3V3', 'wire-0'] }],
};

test('原生仪器验证位号、模型和图上端点，LA2 不能冒充原生探针', () => {
	for (const [kind, prefix, model] of [['PRV', 'PRV', 'probe'], ['PRX', 'PRX', 'logicProbe'], ['Scope', 'OSC', 'oscilloscope']]) {
		const uuid = body(model).uuid;
		assert.equal(meterKind(kind, prefix + 9, uuid), kind);
		assert.throws(() => meterKind(kind, 'LA2', uuid), /位号/);
		assert.throws(() => meterKind(kind, prefix + 9, 'foreign'), /器件/);
	}
	assert.deepEqual(measuredPins(board, ['0,10', '10,10'], new Set()), [3]);
	assert.deepEqual(measuredPins(board, ['11,10'], new Set()), []);
	assert.throws(() => measuredPins(board, ['0,10'], new Set(['10,10'])), /仪器地/);
});

test('保持本次原生通道，图纸阻值、连接器、单步时间任一不匹配均拒绝', () => {
	const plan = bindPorts(xml, board, ['a']);
	assert.equal(plan.drivers[0].probe, 'Probe-1-Resistor-19-rPin');
	assert.equal(plan.drivers[0].io, 3);
	assert.match(plan.circuit, /Resistance="30 Ω"/);
	assert.throws(() => bindPorts(xml.replace('10000 Ω', '1 Ω'), board, ['a']), /电阻/);
	assert.throws(() => bindPorts(xml.replace('10000000', '10000001'), board, ['a']), /步长/);
	assert.throws(() => bindPorts(xml.replace('endpinid="Resistor-19-rPin"', 'endpinid="Y"'), board, ['a']), /断开/);
	const shared = bindPorts(xml, { ...board, gpio: new Map([[4, 'wire-0'], [5, 'wire-0']]) }, ['a']);
	assert.equal(shared.drivers.length, 2);
	assert.equal(shared.drivers[0].probe, shared.drivers[1].probe);
	assert.notEqual(shared.drivers[0].wire, shared.drivers[1].wire);
	assert.throws(() => bindPorts(xml, { ...board, gpio: new Map([[4, 'wire-1']]) }, ['a']), /端点/);
});

test('原生回放按实际连通关系接入并联支路，保留原探头，拒绝同名断网', () => {
	const drawing = {
		...board,
		resistors: [...board.resistors, { uid: 'b', ohms: 330, nets: ['', 'wire-0', 'GND'] }],
	};
	const parallel = xml.replace('<item itemtype="Connector"', [
		'<item itemtype="Resistor" CircId="Resistor-20" Resistance="330 Ω"/>',
		'<item itemtype="Wire" CircId="Wire-4"/>',
		'<item itemtype="Connector" uid="Connector-27" startpinid="Wire-4-rPin" endpinid="Resistor-20-lPin"/>',
		'<item itemtype="Connector"',
	].join('\n'));
	const result = bindPorts(parallel, drawing, ['a', 'b']);
	assert.equal(result.drivers[0].probe, 'Probe-1-Resistor-19-rPin');
	assert.equal(result.ids.get('b'), 'Resistor-20');
	assert.throws(() => bindPorts(parallel.replace('Wire-4-rPin', 'Wire-5-rPin'), drawing, ['a', 'b']), /断开/);
});

test('停止和暂停不推进，CPU 跟随累计皮秒，过期测量或求解跨步立即终止', () => {
	const plan = bindPorts(xml.replace('10000000', '1010000'), board, ['a']);
	const probe = plan.drivers[0].probe;
	const wire = plan.drivers[0].wire;
	const image = new Uint8Array(48);
	image.set([0xE9, 1]);
	image[12] = 5;
	image[47] = 0xEF;
	for (const error of ['stale', 'jump', 'stop']) {
		let time = 1;
		let cycles = 0;
		let late = false;
		let input;
		const cpu = {
			cycles: () => cycles,
			cycles_per_us: () => 160,
			faulted: () => false,
			gpio_state: () => [0, 0, 0],
			gpio_set_input: (pin, high) => { input = [pin, high]; },
			load_firmware() {},
			load_default_rom() {},
			run_until(n) {
				cycles += n;
				return '';
			},
		};
		const kernel = {
			_getSimulationTime: () => time,
			_getSimulationState: () => 5,
			_startSimulation() {},
			_stopSimulation() {},
			_setSimulationSpeed(n) { assert.equal(n, 1); },
			_stepSimulation() { time += plan.step * (late && error === 'jump' ? 2 : 1); },
			ccall(name) {
				if (name === 'loadCircuitFromFile')
					return 0;
				const t = time - plan.step;
				return JSON.stringify({ [probe]: [[late ? 1 : t, 3.3]], [wire]: [[t, 0]] });
			},
		};
		const session = new PortEngine(kernel, cpu, image, plan);
		session.paused = true;
		assert.equal(session.step(), undefined);
		assert.equal(time, 1);
		session.paused = false;
		for (let i = 0; i < 100; i++) session.step();
		assert.deepEqual(input, [3, true]);
		assert.equal(cycles, 16160);
		assert.equal(session.elapsedPs, 101000000);
		late = true;
		if (error === 'stop')
			session.stop();
		assert.throws(() => session.step(), /缺少本步|跨步|终止/);
		assert.throws(() => session.step(), /终止/);
		assert.equal(cycles, 16160);
	}
});

test('独立网表按真实焊盘和电阻两端建立支路，换脚不依赖器件枚举次序', async () => {
	const { standalonePlan } = await import('../../src/standalone.ts');
	const target = {
		gpio: new Map([[5, 'wire-0'], [6, 'wire-1']]),
		mcu: { profile: JSON.parse(readFileSync('../sensor-sdk/examples/esp32c3.binding.json')).id, nets: ['', '3V3', '3V3', '', 'wire-0', 'wire-1'], pins: [{ number: '4', x: 1, y: 4 }, { number: '5', x: 1, y: 5 }] },
		wires: [{ line: [1, 4, 11, 4] }, { line: [1, 5, 11, 5] }],
		leds: [],
		switches: [],
		resistors: [
			{ uid: 'down', ohms: 2200, nets: ['', 'wire-1', 'GND'] },
			{ uid: 'up', ohms: 10000, nets: ['', '3V3', 'wire-0'] },
		],
	};
	const plan = standalonePlan(target);
	assert.equal(plan.step, 10000000);
	assert.ok(plan.drivers.find(d => d.io === 5).probe.endsWith(`${plan.ids.get('up')}-rPin`));
	assert.ok(plan.drivers.find(d => d.io === 6).probe.endsWith(`${plan.ids.get('down')}-lPin`));
	assert.match(plan.circuit, /Ground-\d+-Gnd/);
	target.resistors.reverse();
	assert.deepEqual(standalonePlan(target).ids, plan.ids);
	const broken = structuredClone(target);
	broken.wires[1].line[0] = 2;
	assert.throws(() => standalonePlan(broken), /断开/);
	target.resistors[0].nets[1] = 'wire-2';
	assert.throws(() => standalonePlan(target), /电源或地/);
});
