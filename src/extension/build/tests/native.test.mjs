import assert from 'node:assert/strict';
import test from 'node:test';
import { channels, intensity, plan } from '../../src/devices.ts';
import { canonicalWire, NativePage, pack, tabs, unpack } from '../../src/native.ts';

test('反向端点、换序与合并直线等价，间隙、错网或缺段不等价', () => {
	const expected = canonicalWire({ net: 'A', line: [[10, 0, 10, 8], [0, 0, 4, 0], [4, 0, 10, 0]] });
	assert.equal(canonicalWire({ net: 'A', line: [10, 0, 0, 0, 10, 8, 10, 0] }), expected);
	assert.notEqual(canonicalWire({ net: 'B', line: [10, 0, 0, 0, 10, 8, 10, 0] }), expected);
	assert.notEqual(canonicalWire({ net: 'A', line: [10, 0, 5, 0, 0, 0, 4, 0, 10, 8, 10, 0] }), expected);
	assert.throws(() => canonicalWire({ net: '', line: [1, 2, 3] }), /端点/);
	assert.throws(() => canonicalWire({ net: '', line: [1, 2, 3, 4] }), /斜向/);
});

test('仿真页索引分段满足 255 字符限制，丢段拒绝恢复，分屏均可查找', () => {
	const map = { project: 'test', wires: Array.from({ length: 300 }, (_, n) => `id${n}`) };
	const props = pack(map);
	assert.ok(Object.values(props).every(v => v.length < 255));
	assert.deepEqual(unpack(props), map);
	delete props.CosimPageV2_1;
	assert.throws(() => unpack(props), /映射不完整/);
	assert.deepEqual(tabs({ children: [{ tabs: [1] }, { children: [{ tabs: [2] }] }] }), [1, 2]);
});

test('四脚开关成对收拢至官方 SPST，LED 按阳极对脚，不改原图', () => {
	const pins = [[80, 60], [120, 60], [80, 40], [120, 40]].map(([x, y], i) => ({ x, y, number: String(i + 1) }));
	const sw = { model: 'SW', pins: [...pins].reverse(), x: 100, y: 50, uid: 'sw', ref: 'SW1' };
	const led = { model: 'LED', pins: pins.slice(0, 2), x: 100, y: 60, uid: 'led', ref: 'D1' };
	const wires = [[150, 60, 120, 60, 120, 60, 80, 60], [15, 40, 80, 40, 80, 40, 120, 40]].map(line => ({ line, net: '' }));
	const board = { mcu: { pins: [] }, switches: [sw], leds: [led], resistors: [], wires };
	const before = JSON.stringify(board);
	const result = plan(board);
	assert.equal(JSON.stringify(board), before);
	assert.deepEqual(result.devices[0].anchors, [[120, 60], [80, 60]]);
	assert.deepEqual(result.devices[1].anchors, [[73, 50], [127, 50]]);
	assert.deepEqual(result.wires[0].line, [127, 60, 127, 50, 150, 60, 127, 60]);
	assert.deepEqual(result.wires[1].line, [73, 40, 73, 50, 15, 40, 73, 40]);
	assert.throws(() => plan({ ...board, wires: [] }), /外接引线/);
});

test('原生仿真通道跟随当次网表，拒绝错页、丢灯或重复 ID', () => {
	const xml = '<item itemtype="Led" CircId="Led-34"/><item itemtype="Led" CircId="Led-29"/>';
	assert.equal(channels(xml, ['b', 'a']).get('a'), 'Led-29');
	assert.throws(() => channels(xml, ['a']));
	assert.throws(() => channels(xml.replace('29', '34'), ['a', 'b']));
	assert.ok(intensity(0) === 0 && intensity(1) < intensity(4) && intensity(30) === 255);
});

test('图框快查始终限定当前工程和当前页，拒绝空白、重复或切换后的图框', async () => {
	const original = globalThis.eda;
	let project = 'mine';
	let frames = ['target'];
	let full = 0;
	let calls = 0;
	globalThis.eda = {
		dmt_Project: { getCurrentProjectInfo: () => ({ uuid: project }) },
		sch_PrimitiveComponent: {
			getAllPrimitiveId(kind, crossPage) {
				calls++;
				assert.equal(kind, 'sheet');
				assert.equal(crossPage, false);
				return frames;
			},
			getAll() {
				full++;
				return [
					{ getState_ComponentType: () => 'sheet', getState_PrimitiveId: () => 'target' },
					{ getState_ComponentType: () => 'part', getState_OtherProperty: () => ({ Value: ' ' }), getState_Designator: () => 'LA8' },
				];
			},
		},
	};
	try {
		const view = new NativePage({ project: 'mine', frame: 'target' }, {}, {});
		assert.equal(await view.active(), true);
		for (frames of [[], ['other'], ['target', 'target']]) {
			assert.equal(await view.active(), false);
			await assert.rejects(view.ensure(), /已离开/);
		}
		project = 'other';
		frames = ['target'];
		assert.equal(await view.active(), false);
		assert.equal(calls, 7);
		assert.equal(full, 0);
		project = 'mine';
		assert.equal(await view.active(true), true);
		assert.deepEqual(view.emptyValues, ['LA8']);
		assert.equal(full, 1);
	}
	finally { globalThis.eda = original; }
});

test('单个 SPST 对应一个开关，连接期间发送亮度帧，零图元写入', async () => {
	const frames = [];
	let frame = 'target';
	const original = globalThis.eda;
	globalThis.eda = {
		dmt_Project: { getCurrentProjectInfo: () => ({ uuid: 'test' }) },
		sch_PrimitiveComponent: { getAll: kind => kind
			? [{ getState_PrimitiveId: () => 'light' }]
			: [{ getState_ComponentType: () => 'sheet', getState_PrimitiveId: () => frame }] },
		sch_SimulationEngine: { pushData: (kind, data) => {
			assert.equal(kind, 'STREAM_DATA');
			frames.push(JSON.parse(data));
		} },
	};
	try {
		const map = { project: 'test', frame: 'target', bodies: [{ uid: 'sw', body: 'button' }, { uid: 'led', body: 'light' }] };
		const view = new NativePage(map, { switches: [{ uid: 'sw' }], leds: [{ uid: 'led' }] }, {});
		assert.equal(view.switchFor('button').uid, 'sw');
		assert.equal(view.switchFor('light'), undefined);
		view.rebuild = async () => {}; // Rendering only. Full readback is tested in the package suite.
		const running = { state: { currents: new Map([['led', 3.514]]) } };
		await view.start('<item itemtype="Led" CircId="Led-52"/>');
		await view.render(running);
		assert.equal(frames.length, 1);
		view.paused = true;
		await view.render(running);
		await view.render(running);
		assert.equal(frames.length, 1);
		assert.equal(frames[0]['Led-52'][0][1], String(intensity(3.514)));
		frame = 'source';
		await assert.rejects(view.render(), /离开绑定/);
		frame = 'target';
		await view.render();
		assert.equal(frames[1]['Led-52'][0][1], '0');
		view.reset();
		await view.render(running);
		assert.equal(frames.length, 2);
	}
	finally { globalThis.eda = original; }
});

test('开始页仍有仿真标签时安全退出，当前仿真页的 SDK 故障仍上报', async () => {
	const original = globalThis.eda;
	const view = new NativePage({ project: 'mine', frame: 'frame', target: 'sim@mine' }, {}, {});
	let doc;
	let cause = new Error('获取所有器件的图元ID失败。请先调用 dmt_EditorControl.openDocument 激活目标图页');
	globalThis.eda = {
		dmt_Project: { getCurrentProjectInfo: () => ({ uuid: 'mine' }) },
		dmt_SelectControl: { getCurrentDocumentInfo: () => doc },
		dmt_EditorControl: { getSplitScreenTree: () => ({ tabs: [{ tabId: 'sim@mine', documentType: 9 }] }) },
		sch_PrimitiveComponent: { getAllPrimitiveId() { throw cause; } },
	};
	try {
		assert.equal(await view.active(), false);
		doc = { tabId: 'sim@mine', documentType: 9 };
		await assert.rejects(view.active(), cause);
		doc = undefined;
		cause = new Error('其他 SDK 故障');
		await assert.rejects(view.active(), cause);
		globalThis.eda.sch_PrimitiveComponent.getAllPrimitiveId = () => ['frame'];
		assert.equal(await view.active(), true);
	}
	finally { globalThis.eda = original; }
});

test('开关按明确位号绑定并拒绝错配/重复/部分标注，contact 按实时 sim.closed 去重', async () => {
	const original = globalThis.eda;
	globalThis.eda = {
		dmt_Project: { getCurrentProjectInfo: () => ({ uuid: 'test' }) },
		sch_PrimitiveComponent: { getAll: kind => kind
			? [
					{ getState_PrimitiveId: () => 'sw-body-1' },
					{ getState_PrimitiveId: () => 'sw-body-2' },
					{ getState_PrimitiveId: () => 'led-body-1' },
				]
			: [{ getState_ComponentType: () => 'sheet', getState_PrimitiveId: () => 'target' }] },
	};
	try {
		const map = {
			project: 'test', frame: 'target',
			bodies: [
				{ uid: 'sw1', body: 'sw-body-1' },
				{ uid: 'sw2', body: 'sw-body-2' },
				{ uid: 'led1', body: 'led-body-1' },
			],
		};
		const board = {
			switches: [{ uid: 'sw1', ref: 'SW1' }, { uid: 'sw2', ref: 'SW2' }],
			leds: [{ uid: 'led1', ref: 'LED1' }],
		};
		const view = new NativePage(map, board, {});
		view.rebuild = async () => {};
		// Real 4.1.128 exports repeat the transient channel as the label.
		const xml = '<circuit><item itemtype="Led" CircId="Led-19" label="Led-19"/>'
			+ '<item itemtype="Switch" CircId="Switch-28" label="Switch-28" Checked="false"/>'
			+ '<item itemtype="Switch" CircId="Switch-29" label="Switch-29" Checked="true"/></circuit>';
		await view.start(xml);
		assert.equal(view.lights.get('led1'), 'Led-19');
		assert.deepEqual(view.contacts.get('Switch-28'), { uid: 'sw1', closed: false });
		assert.deepEqual(view.contacts.get('Switch-29'), { uid: 'sw2', closed: true });
		view.ownsOutput = true;
		await view.attachHostNetlist(xml.replace('label="Switch-28"', 'label="Switch-28" Designator="SW2"')
			.replace('label="Switch-29"', 'label="Switch-29" Designator="SW1"'));
		assert.equal(view.contacts.get('Switch-28').uid, 'sw2');
		await assert.rejects(view.attachHostNetlist(xml.replace('label="Switch-29"', 'label="SW2"')), /映射冲突/);
		assert.equal(view.contacts.get('Switch-28').uid, 'sw2');
		// Swapped order with explicit Designator binds accurately.
		await view.start('<circuit><item itemtype="Led" CircId="Led-20" Designator="LED1"/><item itemtype="Switch" CircId="Switch-41" Designator="SW2" Checked="false"/><item itemtype="Switch" CircId="Switch-40" Designator="SW1" Checked="false"/></circuit>');
		assert.equal(view.contacts.get('Switch-40').uid, 'sw1');
		assert.equal(view.contacts.get('Switch-41').uid, 'sw2');
		// Deduplicates against currentClosed (sim.closed), not stale sw.closed.
		assert.equal(view.contact({ updateCirID: 'Switch-41', attrInput: 'Checked', updateValueStr: false }, new Set(['sw2'])), 'sw2');
		assert.equal(view.contact({ updateCirID: 'Switch-41', attrInput: 'Checked', updateValueStr: false }, new Set()), undefined);
		// Sync updates cached contact state.
		view.syncContact('sw1', true);
		assert.equal(view.contacts.get('Switch-40').closed, true);
		// Partial, duplicate, and unknown labels must throw explicit conflicts.
		await assert.rejects(view.start('<circuit><item itemtype="Led" CircId="Led-20" Designator="LED1"/><item itemtype="Switch" CircId="Switch-40" Designator="SW1" Checked="false"/><item itemtype="Switch" CircId="Switch-41" Checked="false"/></circuit>'), /映射冲突/);
		await assert.rejects(view.start('<circuit><item itemtype="Led" CircId="Led-20" Designator="LED1"/><item itemtype="Switch" CircId="Switch-40" Designator="SW1" Checked="false"/><item itemtype="Switch" CircId="Switch-41" Designator="SW1" Checked="false"/></circuit>'), /重复映射/);
		await assert.rejects(view.start('<circuit><item itemtype="Led" CircId="Led-20" Designator="LED1"/><item itemtype="Switch" CircId="Switch-40" Designator="SW9" Checked="false"/><item itemtype="Switch" CircId="Switch-41" Designator="SW2" Checked="false"/></circuit>'), /不匹配/);
	}
	finally { globalThis.eda = original; }
});
