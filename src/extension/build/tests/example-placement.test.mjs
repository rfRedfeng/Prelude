import { displayLayout } from '../../src/display-layout.ts';
import { labNetwork } from '../../src/lab-network.ts';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import { build } from 'esbuild';
import JSZip from 'jszip';
import { exampleLayouts } from '../../config/example-layouts.mjs';

const layouts = await exampleLayouts();
test('04 原理图与菜单放置的 V2、V3 均朝下并接入传感器电源', async () => {
	// Check the stored angles independently. An inverted fixture used to
	// cancel the inverted project angles while leaving both rails floating.
	const file = new URL('../../../../examples/04-Bus-Display/Prelude-04.epro2', import.meta.url);
	const archive = await JSZip.loadAsync(await readFile(file));
	const text = await archive.file('Prelude-04.epru').async('string');
	const saved = text.trim().split(/\r?\n/).flatMap(row => {
		const split = row.indexOf('||');
		return JSON.parse(row.slice(0, split)).type === 'COMPONENT'
			? [JSON.parse(row.slice(split + 2).replace(/\|$/, ''))] : [];
	});
	const { elements, routes } = layouts.buses;
	const graph = labNetwork(routes.map(r => ({ label: r.net, line: r.line })), [], true);
	for (const [ref, x, y, load] of [['V2', 1105, 635, 'LX2'], ['V3', 845, 630, 'GY1']]) {
		const source = saved.find(p => p.x === x && p.y === y + 10);
		assert.equal(source.rotation, 270, ref + ' 工程旋转角');
		const rail = elements.find(p => p.ref === ref);
		assert.deepEqual([rail.model, rail.rotation, rail.value], ['V', 270, '3.3V']);
		assert.deepEqual(rail.pins, [{ number: '1', x, y }]);
		const vcc = elements.find(p => p.ref === load).pins.find(pin => pin.number === '1');
		assert.ok(graph.net(x, y));
		assert.equal(graph.net(x, y), graph.net(vcc.x, vcc.y), ref + ' → ' + load);
	}
});

const result = await build({
	stdin: {
		resolveDir: fileURLToPath(new URL('../../src/', import.meta.url)),
		contents: "export * from './lab-experiment.ts'; export { body } from './registry.ts';",
	},
	define: { COSIM_F429: 'true', COSIM_PIN_ENGINES: 'true' },
	format: 'iife', globalName: 'placement', bundle: true, write: false,
});
const create = compileFunction(result.outputFiles[0].text + '\nreturn placement;', ['eda']);
const wrap = fields => Object.fromEntries(Object.keys(fields).map(k => ['getState_' + k, () => fields[k]]));

// Parse the symbols supplied by Prelude's live library, independently of the
// pins saved in the project. Only the five host primitives are simulated here.
async function libraryPart(provider, uuid) {
	const device = await provider.device.getDetail(uuid);
	const rows = (await device.symbol.data.text()).trim().split('\n').map(r => JSON.parse(r));
	const pins = rows.filter(r => r[0] === 'PIN').map(([, id, , , x, y]) => {
		const attr = key => rows.find(r => r[0] === 'ATTR' && r[2] === id && r[3] === key)[4];
		return [x, y, attr('NUMBER'), attr('NAME')];
	});
	return { pins, props: device.attributes };
}
function host(fault = '') {
	const parts = new Map(), wires = new Map();
	let provider, frame = 'page', creates = 0, deletes = 0;
	const sheet = wrap({ PrimitiveId: frame, ComponentType: 'sheet' });
	const eda = {
		dmt_Project: { getCurrentProjectInfo: () => ({ uuid: 'project' }) },
		dmt_SelectControl: { getCurrentDocumentInfo: () => ({ documentType: 1, uuid: frame, parentProjectUuid: 'project', tabId: 'test@project' }) },
		dmt_Schematic: { getAllSchematicPagesInfo: () => [{ uuid: frame, parentSchematicUuid: 'schematic' }] },
		sys_Storage: { getExtensionUserConfig: () => undefined },
		sch_ManufactureData: { getNetlistFile() {
			const graph = labNetwork([...wires.values()].map(w => ({ line: w.getState_Line(), label: w.getState_Net() })), [], true);
			const components = Object.fromEntries([...parts].map(([id, part]) => [id, {
				props: { ...part.OtherProperty, Designator: part.Designator },
				pinInfoMap: Object.fromEntries(part.pads.map(pin => [pin.getState_PinNumber(), {
					number: pin.getState_PinNumber(), name: pin.getState_PinName(), net: graph.net(pin.getState_X(), pin.getState_Y()),
				}])),
			}]));
			if (fault === 'missing-all') return new Blob(['{"components":{}}']);
			if (fault === 'missing-pcb') {
				const chip = [...parts.values()].find(p => p.Designator === 'U1');
				chip.AddIntoPcb = true;
				delete components[chip.UniqueId];
			}
			if (fault === 'mixed' || fault === 'conflict' || fault === 'unknown') {
				for (const [id, part] of Object.entries(components)) {
					if (part.props['Prelude Device']) {
						if (fault === 'unknown') parts.get(id).OtherProperty = {};
						delete components[id];
					}
					else if (fault === 'conflict' && part.props.Designator === 'R1') {
						for (const pin of Object.values(part.pinInfoMap)) pin.net = 'CONFLICT';
					}
				}
			}
			return new Blob([JSON.stringify({ components })]);
		} },
		dmt_EditorControl: { getSplitScreenTree: () => ({ tabs: [{ documentType: 1, tabId: 'test@project' }] }) },
		lib_LibrariesList: {
			getSystemLibraryUuid: () => 'system',
			registerExtendLibrary: (_, api) => { provider = api; return 'registered-prelude'; },
		},
		sys_FileSystem: {
			getExtensionFile: path => {
				assert.equal(path, 'dist/example-layouts.json');
				return new Blob([JSON.stringify(layouts)]);
			},
		},
		sch_PrimitiveComponent: {
			getAll: kind => [
				...(!kind ? [sheet] : []),
				...(fault === 'netflag' && !kind ? [wrap({ ComponentType: 'netflag' })] : []),
				...[...parts.values()].map(wrap),
			],
			getAllPrimitiveId: () => [frame],
			getAllPinsByPrimitiveId: id => parts.get(id).pads,
			create: async ({ libraryUuid, uuid }, X, Y, _, Rotation) => {
				const id = 'p' + ++creates;
				const { pins, props } = libraryUuid === 'system' ? system.get(uuid) : await libraryPart(provider, uuid);
				const pads = pins.map(([x, y, PinNumber, PinName]) => {
					for (let a = Rotation; a > 0; a -= 90) [x, y] = [-y, x];
					return wrap({ X: X + x + Number(fault === 'pin'), Y: Y + y, PinNumber, PinName });
				});
				const data = {
					X, Y, Rotation, Mirror: false, pads, UniqueId: id, PrimitiveId: id, ComponentType: 'part',
					Component: { uuid }, Symbol: { uuid }, OtherProperty: props,
				};
				parts.set(id, data);
				if (fault === 'switch') frame = 'other';
				return wrap(data);
			},
			modify: (id, patch) => Object.assign(parts.get(id), { Designator: patch.designator, OtherProperty: patch.otherProperty }),
			delete: ids => { deletes++; return ids.every(id => parts.delete(id)); },
		},
		sch_PrimitiveWire: {
			getAll: () => [...wires.values()],
			create: (Line, Net = '') => {
				if (fault === 'wire' && wires.size === 3) return;
				assert.ok(Line.every(([x, y, a, b]) => (x !== a) !== (y !== b)));
				const id = 'w' + wires.size;
				const item = wrap({ Line, Net, PrimitiveId: id });
				wires.set(id, item);
				return item;
			},
			delete: ids => { deletes++; return ids.every(id => wires.delete(id)); },
		},
	};
	for (const kind of ['Arc', 'Rectangle', 'Object', 'Bus', 'Circle', 'Polygon', 'Attribute', 'Text'])
		eda['sch_Primitive' + kind] = { getAll: () => kind === 'Text' && fault === 'text' ? [{}] : [] };
	const { placeExample, placeThermal, body } = create(eda);
	const system = new Map();
	for (const [key, title, model, xs] of [
		['G', 'Ground', 'd7342c605c3e490394b955d1289b7e9e', [0]],
		['V', 'Rail', 'e361280e076044b7ac25ead4da468c6c', [10]],
		['R', 'Resistor', '8be60972bfca48309599b114ee1ccaf4', [-20, 20]],
		['SW', 'SPST', '297204aca42f4c8b975c2bc006e9ca18', [-27, 27]],
		['LED', 'LED', '44bd69847a634b36a1289e6297577e87', [-20, 20]],
	]) {
		system.set(body(key).uuid, {
			props: { 'Sim Model': model, 'Sim Model Title': title },
			pins: xs.map((x, i) => [x, 0, String(i + 1), String(i + 1)]),
		});
	}
	return {
		run: id => id === 'thermal' ? placeThermal('project', 'page') : placeExample('project', 'page', id),
		count: () => ({ parts: parts.size, wires: wires.size, creates, deletes }),
	};
}

for (const id of ['thermal', 'pwm', 'displays', 'buses']) {
	test(`示例 ${id} 由已登记器件与实际导线重建，拒绝重复放置`, async () => {
		const h = host();
		const view = await h.run(id);
		const before = h.count();
		assert.equal(before.parts, layouts[id]?.elements.length ?? 16);
		assert.equal(before.wires, layouts[id]?.routes.length ?? 14);
		assert.equal(view.board.mcu.ref, 'U1');
		await view.rebuild();
		assert.deepEqual(view.instruments.map(m => m.body.ref).sort(), id === 'pwm' ? ['LA1', 'SC1'] : id === 'displays' ? ['LA1'] : []);
		if (id === 'buses' || id === 'displays') assert.ok(view.board.parts.some(p => p.ref === 'OLED1'));
		if (id === 'buses') {
			const { board } = view;
			assert.ok(board.parts.some(p => p.ref === 'FL1'));
			const mqtt = board.parts.find(p => p.ref === 'MQ1');
			assert.equal(mqtt.profile, 'prelude.mqtt-uart.v1');
			assert.equal(mqtt.nets[3], board.mcu.nets[99]); // PA9 → RX
			assert.notEqual(mqtt.nets[3], mqtt.nets[4]);
			const pull = board.resistors.find(p => p.ref === 'R7');
			assert.ok(pull.nets.includes(mqtt.nets[4]) && pull.nets.includes('3V3'));
		}
		for (const meter of view.instruments)
			assert.ok(meter.clips.length >= 2, meter.body.ref + ' 至少接入两路');
		if (id === 'displays') {
			const { board } = view;
			const placement = displayLayout(board);
			const [sda, scl] = board.mcu.nets.slice(3, 5);
			assert.ok(sda && scl && sda !== scl && !sda.startsWith('\0') && !scl.startsWith('\0'));
			for (const ref of ['OLED1', 'LCD1']) {
				const panel = board.parts.find(p => p.ref === ref);
				assert.deepEqual(panel.nets.slice(1), ['GND', '3V3', scl, sda], ref + ' 供电及共享总线');
				assert.ok(placement.get(panel.uid)?.anchor, ref + ' 紧凑符号可在原图绘制完整画面');
			}
		}
		await assert.rejects(h.run(id), /空白/);
		assert.deepEqual(h.count(), before);
	});
}
test('含文字或网络标识的图页不创建任何器件，切页不删除异页内容', async () => {
	for (const fault of ['text', 'netflag']) {
		const h = host(fault);
		await assert.rejects(h.run('pwm'), /空白/);
		assert.equal(h.count().creates, 0);
	}
	const changed = host('switch');
	await assert.rejects(changed.run('pwm'), /切页/);
	assert.equal(changed.count().deletes, 0);
});
test('引脚偏移或中途接线失败只撤回本次创建的器件和导线', async () => {
	for (const fault of ['wire', 'pin']) {
		const h = host(fault);
		await assert.rejects(h.run('displays'), /接线失败|引脚位置/);
		assert.equal(h.count().parts, 0);
		assert.equal(h.count().wires, 0);
	}
});

test('网表省略非 PCB 符号时只按已登记端子与原始导线补读，冲突或未知器件拒绝运行', async () => {
	for (const fault of ['missing-all', 'mixed']) {
		const view = await host(fault).run('thermal');
		const temp = view.board.parts.find(p => p.ref === 'TH1');
		assert.equal(temp.nets[1], view.board.gpio.get(5));
		assert.equal(temp.nets[4], view.board.gpio.get(6));
		assert.notEqual(temp.nets[1], temp.nets[4]);
		assert.equal(view.board.resistors.length, 3);
		for (const id of ['pwm','displays','buses']) {
			const restored = await host(fault).run(id);
			assert.equal(restored.board.mcu.ref, 'U1');
			assert.ok(restored.board.resistors.length > 0);
		}
	}
	await assert.rejects(host('conflict').run('thermal'), /冲突/);
	await assert.rejects(host('unknown').run('thermal'), /不在原理图网表/);
	await assert.rejects(host('missing-pcb').run('thermal'), /不在原理图网表/);
});
