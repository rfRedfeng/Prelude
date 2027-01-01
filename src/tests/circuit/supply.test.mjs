import test from 'node:test';
import assert from 'node:assert/strict';
import { createEnvironment, installPassives } from '../../core/api/index.ts';
import { assembleCircuit } from '../../core/circuit/index.ts';
import { installDevices } from '../../core/devices/catalogue.ts';
import { lcd, oled, mountDisplay } from '../../core/devices/displays.ts';
import { Ssd1306 } from '../../core/devices/ssd1306.ts';
import { Lcd1602 } from '../../core/devices/lcd1602.ts';
import { dht11 } from '../../core/devices/dht11.ts';
import { TimedEngine, initialState } from '../../core/runtime/engine.ts';
import { Peripherals } from '../../core/runtime/peripherals.ts';
import { circuitClock } from '../../core/scheduler/processors.ts';
import { createNodalSolver } from '../../core/solver/solver.ts';
import { espPackage } from '../../kernel/ESP/package.ts';

const pkg = espPackage('C3');
const env = createEnvironment();
installPassives(env);
installDevices(env);
env.installProcessor(pkg);
const near = (a, b, tolerance = 0.00001) => assert.ok(Math.abs(a - b) < tolerance, a + ' vs ' + b);
const part = (uid, profile, terminals, ohms) => ({ uid, ref: uid, profile, version: 1, terminals, ...(ohms && { ohms }) });
function layout() {
	const nets = { VDD: 'OUT', EN: 'OUT', GND: 'GND', EP: 'GND', IO4: 'SIG', IO5: 'RETURN' };
	return { version: 1, supply: { power: '3V3', ground: 'GND', volts: 3.3 }, omitted: [], parts: [
		part('U1', pkg.device.id, Object.fromEntries(pkg.device.pins.map(p => [p.role, nets[p.role] ?? null]))),
		part('VR1', 'generic.ldo33', { IN: '5V', GND: 'GND', OUT: 'OUT' }),
		part('R1', 'generic.resistor', { P: 'SIG', N: 'GND' }, 300),
		part('R2', 'generic.resistor', { P: 'OUT', N: 'GND' }, 1000),
		part('R3', 'generic.resistor', { P: 'OUT', N: 'RETURN' }, 630),
	] };
}
function session(t, data) {
	const { board, electrical } = assembleCircuit(data, env);
	const bus = new Peripherals();
	for (const p of board.parts.filter(p => p.model === 'display')) mountDisplay(bus, p, env);
	const cpu = { ...circuitClock(), pad: io => ({ high: io === 4, low: io === 5 }) };
	const engine = new TimedEngine(cpu, board, electrical, new Map([['U1', cpu]]), createNodalSolver, bus);
	t.after(() => engine.stop());
	const sim = { state: initialState() };
	return { engine, run: (n, sample) => engine.runUntil(sim, n, sample) };
}

test('LDO、内核、GPIO 高低驱动与双屏取电共用同一解，电源和回流端子守恒', t => {
	const data = layout();
	for (const def of [oled, lcd])
		data.parts.push(part(def.id, def.id, { GND: 'GND', VCC: 'OUT', SDA: 'SDA', SCL: 'SCL' }));
	const { run, engine } = session(t, data);
	const pins = new Map();
	run(0, (_, net) => {
		engine.clock.processors[0].supplyCurrents(net, (uid, pin, ma) => pins.set(pin, ma));
		engine.peripherals.terminalCurrents(net, (uid, role, ma) => pins.set(uid + role, ma));
	});
	const voltage = engine.readVoltage('OUT', 'GND');
	assert.ok(voltage > 3.29 && voltage < 3.3);
	const reading = uid => engine.measurements(new Set([uid]))[0];
	const core = reading('U1').ma;
	near(core, voltage / 165 * 1000);
	near(pins.get(1), -core - voltage / 330 * 1000);
	near(pins.get(9), core + voltage / 660 * 1000);
	for (const [def, ma] of [[oled, 0.01], [lcd, 15.1]]) {
		near(reading(def.id).ma, ma * voltage / 3.3);
		near(pins.get(def.id + 'VCC'), -reading(def.id).ma);
		near(pins.get(def.id + 'GND'), reading(def.id).ma);
	}
	near(reading('VR1').ma, -pins.get(1) + voltage + voltage / 660 * 1000 + reading(oled.id).ma + reading(lcd.id).ma);
	engine.setLoad('R2', 60);
	run(100);
	assert.ok(engine.readVoltage('OUT', 'GND') < voltage);
	engine.setLoad('R2', 10);
	assert.throws(() => run(200), /供电欠压/);
});
test('主控拒绝直连 5V、无输入稳压器、输出短路和运行中的供电塌陷', t => {
	for (const [index, pin, value] of [[0,'VDD','5V'], [1,'IN',null], [1,'OUT','GND'], [0,'EN',null]]) {
		const data = layout();
		data.parts[index].terminals[pin] = value;
		assert.throws(() => assembleCircuit(data, env), /电源|供电|需将|5V/);
	}
	const { engine, run } = session(t, layout());
	run(0);
	engine.setLoad('R2', 5);
	assert.throws(() => run(1), /U1.*供电欠压/);
	assert.equal(engine.cpu.cycles(), 0);
});
test('屏幕耗电跟随 OLED 显存、反显、全亮与 LCD 背光', () => {
	const screen = new Ssd1306();
	const send = (...bytes) => { screen.begin(); for (const value of bytes) screen.write(value); };
	assert.equal(screen.supplyUa, 10);
	send(0, 0xaf);
	assert.equal(screen.supplyUa, 1000);
	send(0x40, 0xff, 0xff);
	near(screen.supplyUa, 1000 + 24000 * 16 / 8192);
	send(0, 0xa7);
	near(screen.supplyUa, 25000 - 24000 * 16 / 8192);
	send(0, 0xa5);
	assert.equal(screen.supplyUa, 25000);
	send(0, 0xae);
	assert.equal(screen.supplyUa, 10);
	const panel = new Lcd1602();
	const before = panel.supplyUa;
	panel.write(0);
	assert.equal(before - panel.supplyUa, 15000);
});
test('DHT11 只在有效启动请求与响应结束之间增加电流', () => {
	const sensor = dht11.create(role => role, 1, () => 20);
	const pulse = (now, high) => sensor.channel.sample({
		digital: () => high, voltage: () => high ? 3.3 : 0, v: new Map([['3V3', 3.3]]),
	}, now);
	assert.equal(sensor.supplyUa, 60);
	pulse(1000000, false);
	pulse(1020000, true);
	assert.equal(sensor.supplyUa, 500);
	sensor.observe(1030000);
	assert.equal(sensor.supplyUa, 60);
});
