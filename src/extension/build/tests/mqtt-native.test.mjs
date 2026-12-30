import assert from 'node:assert/strict';
import test from 'node:test';
import { bindingState, compileBindings } from '../../src/bindings.ts';
import { originalParts } from '../../src/board.ts';
import { solve } from '../../src/circuit.ts';
import { coordinate } from '../../src/coordinator.ts';
import { plan } from '../../src/devices.ts';
import { lab } from '../../src/instrument-library.ts';
import { labBindings } from '../../src/lab-page.ts';
import { labCom, labKey, labMqtt, labParts, labVersion } from '../../src/lab-parts.ts';
import { NativePage, openLabPage } from '../../src/native.ts';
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
	assert.equal(entry.attributes['Sim Model Title'], 'PRV');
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
	const view = new NativePage({ bodies: [{ body: 'placed-MQ1', uid: 'MQ1' }] }, board);
	view.board = target;
	assert.equal(view.mqttFor('placed-MQ1'), mqtt(target));
	assert.equal(view.mqttFor('source-MQ1'), undefined);
	const comBoard = compileBindings(raw, { MQ1: { profile: comProfile, pins: pads } });
	comBoard.pinSimulation = true;
	const com = coordinate(comBoard, devices, observed, wires).parts.find(p => p.profile === comProfile);
	assert.equal(com.model, 'COM');
	assert.deepEqual(serialPins(com), mqttPins(mqtt(target)));
	assert.throws(() => mqttPins(com), /MQTT/);
	wires.find(w => w.net === 'MCU_RX').line.pop();
	assert.throws(rebuild, /断开的线段/);
});

test('课堂温控灯从库拖出独立 MQ 与 COM，改位号、接线、版本或脚名后重新读取图页', async (t) => {
	const before = globalThis.eda;
	t.after(() => {
		globalThis.eda = before;
	});
	const { observed, wires } = drawing(mqttThermal());
	observed.push({
		id: 'placed-COM9',
		ref: 'COM9',
		device: labCom.deviceId,
		symbol: labCom.symbolId,
		model: 'PRV',
		pins: labCom.pins.map(p => [p.number, p.name, 670 + p.x, 135 + p.y]),
	});
	wires.push(
		{ net: '3V3', line: [805, 230, 880, 230, 880, 230, 880, 140, 880, 140, 740, 140] },
		{ net: 'GND', line: [805, 210, 820, 210, 820, 210, 820, 120, 820, 120, 740, 120] },
		{ net: 'COM_RX', line: [315, 450, 145, 450, 145, 450, 145, 140, 145, 140, 600, 140] },
		{ net: 'COM_TX', line: [315, 430, 165, 430, 165, 430, 165, 120, 165, 120, 600, 120] },
	);
	const system = {
		Resistor: '8be60972bfca48309599b114ee1ccaf4',
		LED: '44bd69847a634b36a1289e6297577e87',
		Rail: 'e361280e076044b7ac25ead4da468c6c',
		Ground: 'd7342c605c3e490394b955d1289b7e9e',
	};
	const { device } = lab.providers('system');
	const wrap = data => Object.fromEntries(Object.keys(data).map(key => [`getState_${key}`, () => data[key]]));
	const items = [];
	for (const part of observed) {
		const spec = labParts.find(s => s.deviceId === part.device);
		const props = spec
			? (await device.getDetail(spec.deviceId)).attributes
			: {
					'Sim Model': system[part.model],
					'Sim Model Title': part.model,
					'Voltage[V]': part.voltage,
					'Value': part.value,
				};
		items.push(wrap({
			PrimitiveId: part.id,
			ComponentType: 'part',
			Component: { uuid: part.device },
			Symbol: { uuid: part.symbol },
			OtherProperty: props,
			Designator: part.ref === 'MQ1' ? 'MQ27' : part.ref,
			X: 0,
			Y: 0,
			Rotation: 0,
			Mirror: false,
		}));
	}
	const frame = wrap({ PrimitiveId: 'frame', ComponentType: 'sheet' });
	globalThis.eda = {
		dmt_Project: { getCurrentProjectInfo: () => ({ uuid: 'project' }) },
		dmt_SelectControl: { getCurrentDocumentInfo: () => undefined },
		dmt_EditorControl: { getSplitScreenTree: () => ({ tabs: [{ documentType: 9, tabId: 'lab@project' }] }) },
		sch_PrimitiveComponent: {
			getAllPrimitiveId: () => ['frame'],
			getAll: kind => kind ? items : [frame, ...items],
			getAllPinsByPrimitiveId: id => observed.find(p => p.id === id).pins.map(([PinNumber, PinName, X, Y]) => wrap({ PinNumber, PinName, X, Y })),
		},
		sch_PrimitiveWire: { getAll: () => wires.map(({ line }, i) => wrap({ Line: line, Net: '', PrimitiveId: `wire${i}` })) },
		sch_PrimitiveAttribute: { getAll: () => [] },
	};
	// The host now joins equal, non-empty wire labels. A shared label
	// across all signals must be rejected before testing physical wiring.
	const realWires = globalThis.eda.sch_PrimitiveWire.getAll;
	globalThis.eda.sch_PrimitiveWire.getAll = () => realWires().map(w => ({ ...w, getState_Net: () => '同名' }));
	await assert.rejects(openLabPage(), /电源与地短路/);
	globalThis.eda.sch_PrimitiveWire.getAll = realWires;
	const page = await openLabPage();
	const part = page.mqttFor('placed-MQ1');
	const com = page.serialFor('placed-COM9');
	assert.equal(page.serialFor('placed-MQ1'), part);
	assert.equal(page.mqttFor('placed-COM9'), undefined);
	assert.equal(com.model, 'COM');
	assert.deepEqual(serialPins(com), { vdd: '3V3', gnd: 'GND', rx: page.board.gpio.get(1), tx: page.board.gpio.get(2) });
	assert.notEqual(com.nets[3], part.nets[3]);
	assert.notEqual(com.nets[4], part.nets[4]);
	assert.deepEqual(verify(page.board).issues, []);
	const short = { net: 'bad', line: [600, 140, 600, 120] };
	wires.push(short);
	await assert.rejects(page.rebuild(), /COM9 RX 和 TX 短接/);
	wires.pop();
	assert.equal(part.ref, 'MQ27');
	assert.equal(part.uid, 'lab-placed-MQ1');
	assert.equal(part.nets[3], page.board.gpio.get(4));
	assert.equal(part.nets[4], page.board.gpio.get(3));
	assert.notEqual(part.nets[3], part.nets[4]);
	assert.equal(page.terminals.filter(p => p.label.startsWith('MQ27.')).length, 4);
	assert.equal(labBindings(page.board).rows.find(p => p.ref === part.ref).choice.profile, mqttProfile);
	assert.equal((await openLabPage()).mqttFor('placed-MQ1').uid, part.uid);
	wires.splice(wires.findIndex(w => w.net === 'MCU_TX'), 1);
	await page.rebuild();
	assert.deepEqual(verify(page.board).issues, ['MQ27 RX 未连接']);
	assert.equal(page.mqttFor('placed-MQ1').nets[4], page.board.gpio.get(3));
	const props = items.find(p => p.getState_Designator() === 'MQ27').getState_OtherProperty();
	props[labVersion] = '999';
	await assert.rejects(page.rebuild(), /版本/);
	props[labVersion] = '1';
	observed.find(p => p.ref === 'MQ1').pins[2][1] = 'TX';
	await assert.rejects(page.rebuild(), /3 RX/);
});
