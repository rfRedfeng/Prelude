import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { bindingState, compileBindings } from '../../src/bindings.ts';
import { convert } from '../../src/board.ts';
import { defaults, solve } from '../../src/circuit.ts';
import { Observation } from '../../src/observation.ts';
import { resistorReadings } from '../../src/readings.ts';
import { fixture, part, symbols } from './fixture.mjs';

const mcu = 'espressif.c3-wroom-02-n4.rev1';
const sht = 'sensirion.sht31-dis-b2';
const ignore = { profile: 'ignore', pins: {} };
const bindings = {
	processor: { profile: mcu, pins: { 1: 'V+', 2: 'RUN', 4: 'P06', 5: 'P05', 9: '0', 19: 'PAD' } },
	thermometer: { profile: sht, pins: { 1: 'A', 2: 'B', 4: 'C', 5: 'D', 8: 'E' } },
};

function rawPage() {
	const page = fixture();
	return { symbols: symbols(page), components: page.components, wires: page.wires.map(([line, net]) => ({ line, net })) };
}

function custom() {
	const raw = { symbols: [], components: {}, wires: [] };
	function add(uid, ref, pads) {
		const x = raw.symbols.length * 100;
		const pins = Object.entries(pads).map(([number, net], i) => ({ number, net, name: `原脚${i}`, x: x + i * 5, y: 30 }));
		raw.symbols.push({ id: `id-${uid}`, uid, ref, x, y: 0, rotation: 90, mirror: false, pins: pins.map(({ number, x, y }) => ({ number, x, y })) });
		raw.components[uid] = {
			props: { 'Designator': ref, 'Manufacturer Part': '自绘器件', 'Supplier Part': 'C0000', 'Device': `dev-${uid}`, 'Symbol': `sym-${uid}`, 'FootprintName': '自定义' },
			pinInfoMap: Object.fromEntries(pins.map(({ number, name, net }, i) => [`key${i}`, { number, name, net }])),
		};
	}
	add('processor', 'IC8', { 'RUN': '3V3', 'P05': 'clk', 'P06': 'data', 'V+': '3V3', 'PAD': 'GND', '0': 'GND', 'nc': '' });
	add('thermometer', 'TH5', { E: 'GND', A: 'data', B: 'GND', C: 'clk', D: '3V3' });
	return raw;
}

test('未知料号没有独立的封装与量纲依据时，需要确认', () => {
	const raw = rawPage();
	assert.ok(bindingState(raw).rows.every(r => r.origin === 'auto'));
	assert.equal(compileBindings(raw).mcu.physical[1], '1');
	const r = part(raw, 'R1');
	r.props['Manufacturer Part'] = 'unknown';
	const row = bindingState(raw).rows.find(r => r.ref === 'R1');
	assert.equal(row.origin, 'unbound');
	assert.match(row.reason, /确认/);
	assert.throws(() => compileBindings(raw), /R1/);
	const board = compileBindings(raw, { 'instance-R1': { profile: 'generic.resistor', pins: { 1: '2', 2: '1' } } });
	const load = board.resistors.find(r => r.ref === 'R1');
	assert.equal(load.ohms, 330);
	assert.deepEqual(load.nets.slice(1), ['A', 'L1']);
	assert.equal(load.props['Manufacturer Part'], 'unknown');
	const applied = solve(board, new Set(), 1 << 4, 1 << 4);
	const reading = resistorReadings(board, applied.loads).find(p => p.ref === 'R1');
	assert.equal(reading.path, '2 → 1');
	assert.ok(reading.drop > 0 && reading.ma > 0);
	assert.ok(Math.abs(reading.drop * 1000 / reading.r - reading.ma) < 1e-9);
});

test('普通双端无源器件使用原值、原脚号和网络，不要求仿真属性', () => {
	const page = { partial: true, symbols: [], components: {}, wires: [] };
	for (const [ref, Value, a, b, extra] of [
		['R71', '1k2', '3V3', 'tap'],
		['R162', '1kΩ', 'tap', 'GND', { 'Supplier Part':'C21190', 'Manufacturer Part':'0603WAF1001T5E', FootprintName:'R0603' }],
		['C9', '100nF', 'tap', 'GND'],
		['L8', '10mH', 'tap', 'load'],
		['J5', '1kΩ', 'tap', 'GND'],
	]) {
		const pins = [a,b].map((net,i)=>({number:String(i+1),name:'',x:i*20,y:page.symbols.length*40,net}));
		page.symbols.push({id:ref,uid:ref,ref,pins});
		page.components[ref] = {props:{Designator:ref,Value,...extra},pinInfoMap:{p:pins[0],n:pins[1]}};
	}
	const before = structuredClone(page);
	const rows = bindingState(page).rows;
	const board = compileBindings(page,Object.fromEntries(rows.map(row=>[row.uid,row.choice])),true);
	assert.deepEqual(board.resistors.map(p=>p.ohms),[1200,1000]);
	assert.deepEqual(board.resistors[0].nets.slice(1),['3V3','tap']);
	assert.equal(board.resistors[1].props['Supplier Part'],'C21190');
	assert.deepEqual(board.omitted.map(p=>p.ref),['J5']);
	assert.match(board.warnings.join(' '),/J5.*开路/);
	assert.deepEqual(rows.map(row=>row.choice.profile),['generic.resistor','generic.resistor','generic.capacitor','generic.inductor','ignore']);
	assert.deepEqual(page,before);
	assert.equal(bindingState(page,{R71:ignore}).rows[0].origin,'manual');
	page.components.R162.props.FootprintName='CONN-2P';
	assert.equal(bindingState(page).rows[1].choice.profile,'ignore');
	page.components.R71.pinInfoMap.p.name='SDA';
	assert.equal(bindingState(page).rows[0].choice.profile,'ignore');
	page.components.C9.props.Value='bogus';
	assert.equal(bindingState(page).rows[2].origin,'unbound');
});

test('自绘主控与传感器按真实编号、坐标和网络绑定，省略的可选脚彼此隔离', () => {
	const raw = custom();
	const before = structuredClone(raw);
	const state = bindingState(raw, bindings);
	assert.ok(state.rows.every(r => r.origin === 'manual'));
	const roles = id => state.models.find(m => m.id === id).pins.filter(p => !p.optional).map(p => p.role);
	assert.deepEqual(roles(mcu), ['VDD', 'EN', 'GND', 'EP']);
	assert.deepEqual(roles(sht), ['SDA', 'ADDR', 'SCL', 'VDD', 'GND']);
	const board = compileBindings(raw, bindings);
	assert.deepEqual(raw, before);
	assert.deepEqual(board.mcu.physical, bindings.processor.pins);
	assert.equal(board.mcu.pins.length, 6);
	assert.equal(board.mcu.nets[19], 'GND');
	assert.equal(board.mcu.nets[3], '\0processor.3');
	assert.notEqual(board.mcu.nets[3], board.mcu.nets[6]);
	assert.deepEqual(board.mcu.pins.find(p => p.number === '4'), { ...raw.symbols[0].pins.find(p => p.number === 'P06'), number: '4' });
	assert.equal(board.gpio.get(5), 'data');
	assert.equal(board.gpio.get(6), 'clk');
	assert.equal(board.sensors[0].nets[1], 'data');
	assert.deepEqual(board.mcu.props, raw.components.processor.props);
	assert.deepEqual(board.sensors[0].props, raw.components.thermometer.props);
	// Re-reading the target uses the model pin numbers but keeps the
	// original metadata. No assumption about a library part number.
	const components = Object.fromEntries(board.parts.map(p => [p.uid, {
		props: p.props,
		pinInfoMap: Object.fromEntries(state.models.find(m => m.id === p.profile).pins.filter(pin => p.physical[pin.number])
			.map(({ number, label }) => [number, { number, name: label, net: p.nets[number] }])),
	}]));
	const copy = convert(board.parts, components, [], { processor: mcu, thermometer: sht });
	assert.deepEqual(copy.mcu.physical, board.mcu.physical);
	assert.deepEqual(copy.sensors[0].nets, board.sensors[0].nets);
});

test('自绘 IC8 冷启动区分未映射 GPIO 和已映射空脚，保留内部端口观察', async (t) => {
	// This virtual module is supplied by the integrated build.
	const hooks = registerHooks({
		resolve(id, context, next) {
			if (id === 'simulide-original')
				return { url: 'data:text/javascript,export default function(){}', shortCircuit: true };
			return next(id, context);
		},
	});
	const { PanelChannel } = await import('../../src/panel-channel.ts').finally(() => hooks.deregister());
	const original = globalThis.eda;
	t.after(() => {
		globalThis.eda = original;
	});
	let sample;
	globalThis.eda = { sys_MessageBus: { publish(_topic, data) {
		sample = data;
	} } };
	const history = new Observation();
	const state = { images: new Map(), variations: new Map(), settings: new Map(), electrical: defaults() };
	const panel = new PanelChannel(history, () => state);
	function refresh(board) {
		state.prepared = board;
		history.bind(board, board);
		panel.slots = [board.mcu.uid];
		panel.publish();
	}
	const choice = { ...bindings, thermometer: ignore };
	refresh(compileBindings(custom(), choice));
	assert.equal(Object.keys(sample.terminalNames).length, 13);
	assert.deepEqual(sample.unmappedPins, [0, 1, 2, 3, 4, 7, 8, 9, 10, 18, 19]);
	assert.deepEqual(sample.pins.map(p => p.io), [5, 6]);
	panel.receive({ type: 'pinWatch', slot: 0, uid: 'processor', pins: [4, 5, 8] });
	assert.deepEqual(sample.pinWatch, [4, 5, 8]);

	// The original NC pad is now mapped to model pin 3 (IO4), still unwired.
	const processor = { profile: mcu, pins: { ...bindings.processor.pins, 3: 'nc' } };
	refresh(compileBindings(custom(), { ...choice, processor }));
	assert.deepEqual(sample.unmappedPins, [0, 1, 2, 3, 7, 8, 9, 10, 18, 19]);
	assert.deepEqual(sample.pins.map(p => p.io), [5, 6]);
	assert.deepEqual(sample.pinWatch, [4, 5, 8]);
	const raw = rawPage();
	refresh(convert(raw.symbols, raw.components, raw.wires));
	assert.deepEqual(sample.unmappedPins ?? [], []);
	assert.deepEqual(sample.pinWatch, []);
});

test('缺脚、重复、错误选择和遗漏有线脚都不能静默恢复自动绑定', () => {
	const raw = custom();
	for (const [override, expected] of [
		[{ 4: 'P05' }, /重复/],
		[{ 4: 'missing' }, /不存在/],
		[{ 4: '' }, /未映射.*P06/],
		[{ 19: '' }, /必需引脚.*EP/],
		[{ 1: '' }, /必需引脚.*3V3/],
		[{ 9: '' }, /必需引脚.*GND/],
		[{ 20: 'nc' }, /未知模型脚/],
	]) {
		const choices = { ...bindings, processor: { profile: mcu, pins: { ...bindings.processor.pins, ...override } } };
		assert.throws(() => compileBindings(raw, choices), expected);
	}
	const std = rawPage();
	const bad = { 'instance-D7': { profile: 'xinglight.green', pins: { 1: '2', 2: '2' } } };
	assert.equal(bindingState(std, bad).rows.find(r => r.ref === 'D7').origin, 'unbound');
	assert.throws(() => compileBindings(std, bad), /重复/);
	assert.throws(() => compileBindings(std, { 'old-uid': ignore }), /不在当前网表/);
	assert.throws(() => compileBindings(std, { 'instance-D7': { profile: 'unknown', pins: {} } }));
});

test('模板必须具有稳定身份和相同完整脚位，改线、移位、修改位号不复用旧网络', () => {
	const raw = custom();
	const key = bindingState(raw).rows[0].templateKey;
	assert.ok(key);
	const templates = { [key]: bindings.processor };
	const component = raw.components.processor;
	const symbol = raw.symbols[0];
	symbol.ref = component.props.Designator = 'U42';
	symbol.x += 50;
	const pin = Object.values(component.pinInfoMap).find(p => p.number === 'P06');
	pin.net = 'NEW';
	component.pinInfoMap = Object.fromEntries(Object.entries(component.pinInfoMap).reverse());
	const row = () => bindingState(raw, {}, templates).rows[0];
	assert.equal(row().origin, 'template');
	assert.equal(compileBindings(raw, { ...bindings, processor: row().choice }).gpio.get(5), 'NEW');
	assert.equal(bindingState(raw, { processor: ignore }, templates).rows[0].choice.profile, 'ignore');
	for (const field of ['FootprintName', 'Manufacturer Part', 'Device', 'Symbol']) {
		const original = component.props[field];
		component.props[field] += '-2';
		assert.equal(row().origin, 'unbound');
		component.props[field] = original;
	}
	pin.name += '_changed';
	assert.equal(row().origin, 'unbound');
	delete component.props.Device;
	delete component.props.Symbol;
	assert.equal(row().templateKey, '');
	assert.equal(bindingState(raw, {}, { '': bindings.processor }).rows[0].origin, 'unbound');
});

test('显式按开路处理只排除指定器件，仍核验网表和每颗主控的供电', () => {
	const raw = rawPage();
	const board = compileBindings(raw, { 'instance-D3': ignore });
	assert.equal(board.leds.length, 1);
	assert.ok(board.warnings.some(w => /D3.*开路/.test(w)));
	assert.deepEqual(board.wires, raw.wires);
	assert.throws(() => compileBindings(raw, { 'instance-U9': ignore }), /需要一颗/);
	const duplicate = rawPage();
	const second = structuredClone(duplicate.symbols[0]);
	duplicate.symbols.push({ ...second, uid: 'chip2', ref: 'U10', id: 'sym2' });
	duplicate.components.chip2 = structuredClone(duplicate.components[second.uid]);
	duplicate.components.chip2.props.Designator = 'U10';
	const pair = compileBindings(duplicate);
	assert.deepEqual(pair.controllers.map(c => c.part.ref), ['U9', 'U10']);
	assert.notEqual(pair.controllers[0].gpio, pair.controllers[1].gpio);
	assert.throws(() => solve(pair, new Set(), 0, 0), /逐位/);
	pair.pinSimulation = true;
	solve(pair, new Set(), 0, 0);
	pair.controllers[1].part.nets[9] = '3V3';
	assert.throws(() => solve(pair, new Set(), 0, 0), /U10.*接地/);
	raw.components.extra = raw.components['instance-D3'];
	assert.throws(() => compileBindings(raw), /不在当前页/);
	const partial = custom();
	Object.values(partial.components.processor.pinInfoMap).find(p => p.number === 'PAD').net = '3V3';
	const wrong = compileBindings(partial, { ...bindings, thermometer: ignore });
	assert.throws(() => solve(wrong, new Set(), 0, 0), /接地/);
});

test('自绘 IC8 仅按实际端子绑定 S3，支持字母脚号，允许未引出 EP，保留原始料号', () => {
	const raw = custom();
	const before = structuredClone(raw);
	const { models } = bindingState(raw);
	const model = models.find(m => m.target === 'esp32s3');
	assert.equal(model.virtual, true);
	assert.equal(model.engine, 'esp32sim');
	assert.ok(!model.pins.some(p => p.role === 'IO23'));
	const actual = { VDD: 'V+', EN: 'RUN', GND: '0', EP: 'PAD', IO8: 'P06', IO9: 'P05' };
	const choice = () => ({
		...bindings,
		processor: {
			profile: model.id,
			pins: Object.fromEntries(model.pins.filter(p => actual[p.role]).map(p => [p.number, actual[p.role]])),
		},
	});
	const board = compileBindings(raw, choice());
	assert.equal(board.mcu.model, 'ESP32-S3');
	assert.equal(board.mcu.props['Manufacturer Part'], '自绘器件');
	assert.equal(board.mcu.ref, 'IC8');
	assert.equal(board.gpio.get(8), 'data');
	assert.equal(board.gpio.get(9), 'clk');
	assert.deepEqual(raw, before);
	delete actual.EP;
	assert.throws(() => compileBindings(raw, choice()), /已接线引脚未映射/);
	Object.values(raw.components.processor.pinInfoMap).find(pin => pin.number === 'PAD').net = '';
	const simple = compileBindings(raw, choice());
	simple.pinSimulation = true;
	assert.doesNotThrow(() => solve(simple, new Set(), 0, 0));
});


test('原图商城料号按封装脚号自动转换，冒用料号或错脚必须留给人确认', async () => {
	const { installF103 } = await import('../../../kernel/stm32f1/hal/index.ts');
	const { installF429 } = await import('../../../kernel/stm32f4/index.ts');
	const { registry } = await import('../../src/registry.ts');
	for (const [name, install] of [['STM32F103C8T6', installF103], ['STM32F429IGT6', installF429]]) {
		if (!registry.entries('device').some(([, spec]) => spec.match.mpn === name)) install();
	}
	function row(code, mpn, names, net = '') {
		const raw = customSource(code, mpn, names, net);
		return bindingState(raw).rows[0];
	}
	function customSource(code, mpn, names, net) {
		const pins = names.map((name, i) => ({ name, number: String(i + 1), net: i === 2 ? net : '', x: 10 * i, y: 0 }));
		return {
			wires: [], symbols: [{ id: 'component', ref: 'U7', uid: 'test', pins }],
			components: { test: { props: { Designator: 'U7', 'Supplier Part': code, 'Manufacturer Part': mpn },
				pinInfoMap: Object.fromEntries(pins.map(pin => [pin.number, pin])) } },
		};
	}
	for (const [code, mpn, count] of [['C8734', 'STM32F103C8T6', 48], ['C54328', 'STM32F429IGT6', 176]]) {
		const [profile, def] = registry.entries('device').find(([, spec]) => spec.match.mpn === mpn);
		const names = def.pins.map(p => p.label);
		const matched = row(code, mpn, names);
		assert.equal(matched.origin, 'auto', matched.reason);
		assert.equal(matched.choice.profile, profile);
		assert.equal(Object.keys(matched.choice.pins).length, count);
		assert.equal(row(code, mpn, names.slice(1)).origin, 'unbound');
		const legends = count === 48
			? { 2: 'PC13-TAMPER-RTC', 24: 'VDD_1' }
			: { 9: 'PC14-OSC32_IN(PC14)', 124: 'PA13(JTMS-SWDIO)' };
		for (const [pad, label] of Object.entries(legends)) names[Number(pad) - 1] = label;
		assert.equal(row(code, mpn, names).origin, 'auto');
		names[1] = 'PC13-OTHER';
		assert.equal(row(code, mpn, names).origin, 'unbound');
	}
	const { stm32Parts } = await import('../../../kernel/stm32/parts.ts');
	for (const { lcsc, mpn, count } of stm32Parts) {
		const [profile, def] = registry.entries('device').find(([, spec]) => spec.match.mpn === mpn);
		const names = def.pins.map(p => p.label);
		const raw = customSource(lcsc, mpn, names, '');
		const { props, pinInfoMap } = raw.components.test;
		const check = () => bindingState(raw).rows[0];
		props.Manufacturer = 'ST(意法半导体)';
		props.FootprintName = 'LQFP-' + count + '_TEST';
		assert.equal(check().choice?.profile, profile);
		props.FootprintName = 'LQFP-' + (count + 1);
		assert.equal(check().origin, 'unbound');
		delete props.FootprintName;
		const nc = Object.values(pinInfoMap).find(p => p.name === 'NC');
		if (nc) {
			nc.net = 'VCC';
			assert.equal(check().origin, 'unbound');
			nc.net = '';
		}
		assert.equal(row(lcsc, 'STM32-OTHER', names).origin, 'unbound');
		assert.equal(row(lcsc, mpn, names.slice(1)).origin, 'unbound');
		names[names.indexOf('PA1')] = 'PA10';
		assert.equal(row(lcsc, mpn, names).origin, 'unbound');
	}
	const dht = ['VDD', 'DATA', 'NC', 'GND'];
	assert.deepEqual(row('C117051', 'DHT11', dht).choice?.pins, { 1: '1', 2: '2', 3: '4' });
	assert.equal(row('C117051', 'DHT11', dht, 'BAD').origin, 'unbound');
	assert.equal(row('C117051', 'DHT22', dht).origin, 'unbound');
	assert.equal(row('C117051', 'DHT11', dht.reverse()).origin, 'unbound');
	const flash = ['CS#', 'DO', 'WP#', 'GND', 'DI', 'CLK', 'HOLD#', 'VCC'];
	for (const code of ['C82344', 'C179173'])
		assert.deepEqual(row(code, 'W25Q32JVSSIQ', flash).choice?.pins, { 1: '8', 2: '4', 3: '6', 4: '5', 5: '2', 6: '1', 7: '3', 8: '7' });
	assert.equal(row('C82344', 'W25Q32JVSSIQ', ['CS#', 'DO（IO1）', 'IO2', 'GND', 'DI（IO0）', 'CLK', 'IO3', 'VCC']).origin, 'auto');
	assert.equal(row('C179173', 'W25Q32JVSSIQ', ['CS#', 'DO(IO1)', 'WP#(IO2)', 'GND', 'DI(IO0)', 'CLK', 'HOLD# or RESET#(IO3)', 'VCC']).origin, 'auto');
	assert.equal(row('', 'SSD1306', ['GND', 'VCC', 'SCL', 'SDA']).suggestion, 'oled.ssd1306-i2c');
	assert.equal(row('', 'U-unknown', ['GND', 'DATA']).origin, 'unbound');
});
