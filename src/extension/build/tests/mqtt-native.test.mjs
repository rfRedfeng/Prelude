import assert from 'node:assert/strict';
import test from 'node:test';
import { bindingState, compileBindings } from '../../src/bindings.ts';
import { originalParts } from '../../src/board.ts';
import { solve } from '../../src/circuit.ts';
import { coordinate } from '../../src/coordinator.ts';
import { plan } from '../../src/devices.ts';
import { lab } from '../../src/instrument-library.ts';
import { labCom, labKey, labMqtt, labParts, labVersion } from '../../src/lab-parts.ts';
import { comProfile, definition, mqttPins, mqttProfile, serialPins } from '../../src/registry.ts';
import { describeConnections } from '../../src/report.ts';
import { mqttSource, mqttThermal } from './mqtt-fixture.mjs';

const mqtt = board => board.parts.find(p => p.profile === mqttProfile);
const verify = board => solve(board, new Set(), 0, 0);

test('通信分类的串口 MQTT 原生符号、设备与引脚契约一致，不含登录参数', async () => {
	const { device, symbol } = lab.providers('system');
	const { lists } = await device.getList({ query: { classification: ['通信'], wd: '串口 MQTT' } });
	assert.equal(lists.length, 1);
	const entry = await device.getDetail(lists[0].uuid);
	const spec = definition(mqttProfile);
	assert.equal(entry.attributes[labKey], spec.id);
	assert.equal(entry.attributes[labVersion], String(spec.version));
	assert.equal(entry.attributes.Designator, 'MQ1');
	assert.equal(entry.attributes['Sim Model Title'], undefined);
	assert.equal(entry.attributes.Value, entry.value);
	assert.doesNotMatch(JSON.stringify(entry.attributes), /password|username|wss:|clientId/i);
	const data = await (await symbol.getDetail(entry.symbol.uuid)).data.text();
	const rows = data.trim().split('\n').map(line => JSON.parse(line));
	const pads = rows.filter(r => r[0] === 'PIN');
	assert.equal(pads.length, 4);
	const contacts = pads.map(([, id, , , x, y]) => {
		const props = Object.fromEntries(rows.filter(row => row[0] === 'ATTR' && row[2] === id).map(row => [row[3], row[4]]));
		assert.equal(props['Pin Type'], 'Passive');
		return { x, y, number: props.NUMBER, name: props.NAME };
	});
	assert.deepEqual(contacts, labMqtt.pins);
	assert.deepEqual(contacts.map(p => [p.number, p.name]), [['1', 'VDD'], ['2', 'GND'], ['3', 'RX'], ['4', 'TX']]);
	assert.equal(new Set(contacts.map(p => [p.x, p.y].join(','))).size, 4);
	const com = await device.getDetail(labCom.deviceId);
	assert.equal(com.attributes.Designator, 'COM1');
	assert.equal(com.attributes[labKey], comProfile);
	assert.notEqual(com.symbol.uuid, entry.symbol.uuid);
	assert.deepEqual(labCom.pins, contacts);
	assert.equal((await device.getList({ query: { classification: ['通信'], wd: 'UART' } })).count, 2);
	assert.equal((await device.getList({ query: { wd: 'pc串口' } })).lists[0].uuid, labCom.deviceId);
	assert.equal((await device.getList({ query: { wd: '串口MQTT' } })).lists[0].uuid, labMqtt.deviceId);
});

test('串口钳位和短接按实际节点检查，单向应用、串联电阻与可交换 GPIO 不受限', () => {
	const board = mqttThermal();
	const { nets } = mqtt(board);
	assert.deepEqual(mqttPins(mqtt(board)), { vdd: '3V3', gnd: 'GND', rx: board.gpio.get(4), tx: board.gpio.get(3) });
	assert.deepEqual(verify(board).issues, []);
	for (const [pin, net, reason] of [[1, 'GND', /VDD/], [2, '3V3', /共地/], [3, 'GND', /RX/], [4, '3V3', /TX/], [3, nets[4], /短接/]]) {
		const before = nets[pin];
		nets[pin] = net;
		assert.throws(() => verify(board), reason);
		nets[pin] = before;
	}
	[nets[3], nets[4]] = [nets[4], nets[3]];
	assert.deepEqual(verify(board).issues, []);
	nets[4] = '\0MQ1.4';
	assert.deepEqual(verify(board).issues, ['MQ1 TX 未连接']);
	const resistor = { ...board.resistors[0], ref: 'R4', uid: 'r4', ohms: 330, nets: ['', nets[3], 'series'] };
	board.parts.push(resistor);
	board.resistors.push(resistor);
	nets[4] = 'series';
	assert.deepEqual(verify(board).issues, []);
	resistor.ohms = 0;
	assert.throws(() => verify(board), /短接/);
	board.pinSimulation = false;
	assert.throws(() => verify(board), /逐位/);
});

// Recreate the editor's observed pin order, including the system LED's
// reversed numbering. The same geometry is read through both entry points.
function drawing(board) {
	const { devices, wires } = plan(board);
	const observed = originalParts(board).map(p => ({
		id: `placed-${p.uid}`,
		uid: p.uid,
		ref: p.ref,
		device: p.props.Device,
		symbol: p.props.Symbol,
		model: 'PRV',
		pins: p.pins.map(({ number, x, y }) => [p.physical[number], definition(p.profile).pins[number - 1].label, x, y]),
	}));
	for (const d of devices) {
		observed.push({
			id: `placed-${d.uid}`,
			uid: d.uid,
			ref: d.ref,
			model: { R: 'Resistor', LED: 'LED', V: 'Rail', G: 'Ground' }[d.model],
			value: d.value ?? d.ref,
			voltage: d.value,
			pins: d.anchors.map(([x, y], i) => [String(i + 1), '', x, y]),
		});
	}
	return { devices, wires, observed };
}

test('工程图可将普通四脚符号映射到串口连接器，按原件和实际导线核验', () => {
	const raw = mqttSource();
	assert.equal(bindingState(raw).rows.find(p => p.ref === 'MQ1').origin, 'unbound');
	const pads = { 1: 'P', 2: 'N', 3: 'DATA_IN', 4: 'DATA_OUT' };
	for (const p of [raw.symbols.find(p => p.ref === 'MQ1').pins, Object.values(raw.components.MQ1.pinInfoMap)]) {
		for (const pin of p)
			pin.number = pads[pin.number];
	}
	const board = compileBindings(raw, { MQ1: { profile: mqttProfile, pins: pads } });
	board.pinSimulation = true;
	const { devices, wires, observed } = drawing(board);
	const rebuild = () => coordinate(board, devices, observed, wires);
	const target = rebuild();
	assert.equal(mqtt(target).id, 'placed-MQ1');
	assert.equal(mqtt(target).nets[3], target.gpio.get(4));
	assert.equal(mqtt(target).nets[4], target.gpio.get(3));
	const { pins, buses } = describeConnections(board, target);
	assert.deepEqual(pins.find(p => p.io === 4).peers, [{ ref: 'MQ1', pad: 'DATA_IN', role: 'RX' }]);
	assert.deepEqual(buses.map(p => p.ref), ['TH1']);
	const comBoard = compileBindings(raw, { MQ1: { profile: comProfile, pins: pads } });
	comBoard.pinSimulation = true;
	const com = coordinate(comBoard, devices, observed, wires).parts.find(p => p.profile === comProfile);
	assert.equal(com.model, 'COM');
	assert.deepEqual(serialPins(com), mqttPins(mqtt(target)));
	assert.throws(() => mqttPins(com), /MQTT/);
	wires.find(w => w.net === 'MCU_RX').line.pop();
	assert.throws(rebuild, /断开的线段/);
});
