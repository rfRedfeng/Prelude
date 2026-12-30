import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import test from 'node:test';
import { savedSupplies } from '../../src/devices.ts';
import { canonicalWire, savedWireOrder } from '../../src/instrument-wires.ts';
import { decode } from '../../../core/measurement/decode.mjs';
import { Acceptance } from '../../src/acceptance.ts';
import { bindingState, compileBindings } from '../../src/bindings.ts';
import { FirmwareBank } from '../../src/firmware-bank.ts';
import { targets } from '../../src/firmware.ts';
import { applyBindings, transferPage, unpack } from '../../src/native.ts';
import { Observation } from '../../src/observation.ts';
import { checkWord } from './sht31-check.mjs';

// Opt-in regression for a privately captured thermal schematic and its
// SimulIDE copy. Neither drawing nor any of its IDs is bundled in the plugin.
// Preserve the actual rotation and pin anchors, as well as the host quirk
// where getAll() returns [] for existing wires on a simulation sheet.
const sourcePath = process.env.COSIM_THERMAL_PAGE;
const targetPath = process.env.COSIM_THERMAL_TARGET;
const wrap = record => record && Object.fromEntries(Object.entries(record).map(([key, value]) => [`getState_${key}`, () => value]));
function replay(t) {
	const { symbols, components, wires } = JSON.parse(readFileSync(sourcePath)).data;
	const target = JSON.parse(readFileSync(targetPath)).data;
	const { map, parts, related } = target;
	const page = { documentType: 1, tabId: 'original', uuid: map.source, parentProjectUuid: map.project };
	const sourceParts = symbols.map(s => ({
		ComponentType: 'part',
		PrimitiveId: s.id,
		UniqueId: s.uid,
		Designator: s.ref,
		X: s.x,
		Y: s.y,
		Rotation: s.rotation,
		Mirror: s.mirror,
		Component: { libraryUuid: 'source', uuid: components[s.uid].props.Device },
		pins: s.pins.map(q => ({ PinNumber: q.number, X: q.x, Y: q.y })),
	}));
	let onCopy = false;
	const current = () => onCopy ? parts : sourceParts;
	const frame = () => onCopy ? map.frame : 'source-frame';
	const changes = [];
	const sdk = {
		dmt_Project: { getCurrentProjectInfo: () => ({ uuid: map.project }) },
		dmt_Schematic: { getAllSchematicPagesInfo: () => [{ uuid: map.source, parentSchematicUuid: 'source' }] },
		dmt_SelectControl: { getCurrentDocumentInfo: () => onCopy ? undefined : page },
		dmt_EditorControl: {
			getSplitScreenTree: () => ({ tabs: [{ tabId: map.target, documentType: 9 }] }),
			activateDocument: id => (onCopy = id === map.target),
		},
		lib_LibrariesList: { getSystemLibraryUuid: () => 'system' },
		sch_ManufactureData: { getNetlistFile: () => new Blob([JSON.stringify({ components })]) },
		sch_PrimitiveComponent: {
			getAll: kind => (kind ? current() : [{ ComponentType: 'sheet', PrimitiveId: frame() }, ...current()]).map(wrap),
			getAllPrimitiveId: kind => kind === 'sheet' ? [frame()] : [],
			getAllPinsByPrimitiveId: id => current().find(p => p.PrimitiveId === id)?.pins.map(wrap),
			get: id => wrap(current().find(p => p.PrimitiveId === id)),
			modify(id, patch) {
				assert.ok(onCopy);
				const part = current().find(p => p.PrimitiveId === id);
				if (id === map.mcu) {
					assert.deepEqual(Object.keys(patch), ['otherProperty']);
					const props = patch.otherProperty;
					const stable = o => Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith('CosimPageV2') && k !== 'Cosim Runtime'));
					assert.deepEqual(stable(props), stable(part.OtherProperty));
					assert.equal(unpack(props).mcu, id);
					changes.push(id);
					part.OtherProperty = props;
					return wrap(part);
				}
				assert.equal(part.OtherProperty['Cosim Port'], 'EDA-Cosim-LA4-v1');
				assert.deepEqual(patch, { otherProperty: { ...part.OtherProperty, Value: 'EDA-Cosim-LA4-v1' } });
				changes.push(id);
				part.OtherProperty = patch.otherProperty;
				return wrap(part);
			},
		},
		sch_PrimitiveWire: {
			getAll: () => onCopy ? target.wires.map(wrap) : wires.map(([Line, Net]) => wrap({ Line, Net })),
			get: ids => related.wires.filter(wire => ids.includes(wire.PrimitiveId)).map(wrap),
		},
		sch_PrimitiveAttribute: {
			getAll: () => related.parents.map(ParentPrimitiveId => wrap({ Key: 'Relevance', ParentPrimitiveId })),
		},
	};
	for (const kind of ['Arc', 'Rectangle', 'Object', 'Bus', 'Circle', 'Polygon', 'Text'])
		sdk[`sch_Primitive${kind}`] = { getAll: () => [] };
	const original = globalThis.eda;
	globalThis.eda = sdk;
	t.after(() => {
		globalThis.eda = original;
	});
	const source = { symbols, components, wires, sourceParts };
	const baseline = structuredClone(source);
	t.after(() => assert.deepEqual(source, baseline));
	function originalPage() {
		onCopy = false;
	}
	return { page, target, changes, original: originalPage };
}

if (targetPath && sourcePath && process.env.COSIM_TEST_INTEGRATED) {
	test('已配对实图回放 · 空值旧分析仪只更新型号，其他端点和关联线号保持不变', async (t) => {
		const { page, target, changes } = replay(t);
		const baseline = structuredClone(target);
		const analyzer = target.parts.find(p => p.OtherProperty['Cosim Instrument']);
		analyzer.OtherProperty.Value = '';
		const view = await transferPage(page, true);
		assert.deepEqual(changes, [analyzer.PrimitiveId]);
		assert.deepEqual(target, baseline);
		assert.ok((await view.preflight()).ok);
	});

	test('已配对实图回放 · 不改接线，LA 电压解码与固件温度、LED 电流一致，空值阻止后续启动', async (t) => {
		const { page, target, changes } = replay(t);
		const baseline = structuredClone(target);
		const view = await transferPage(page, true);
		const check = await view.preflight();
		assert.ok(check.ok);
		assert.equal(check.nativeErc, 'not-run');
		assert.equal(check.wires, target.map.wires.length);
		assert.deepEqual(view.clips.map(c => c.channel).sort(), ['D0', 'D1', 'GND']);
		const history = new Observation();
		history.bind(view.source, view.board);
		const clock = new Acceptance(history);
		const asset = async name => new Uint8Array(readFileSync(`dist/${name}`));
		const image = targets.bind(view.board.mcu, 'thermal.bin', await asset('thermal.bin'));
		const start = () => clock.start(view, image, asset, new Map());
		try {
			await start();
			for (const [value, lit] of [[22.5, false], [30, true], [28, false]]) {
				clock.set(view.board.sensors[0].ref, 'temperature', value);
				history.recorder.request(200);
				const state = await clock.advance(200000);
				assert.equal(state.leds[0].lit, lit);
				assert.equal(state.pins.find(p => p.io === 7).high, lit);
				assert.ok(state.log.some(line => line.includes(`THERMO: T=${value.toFixed(2)} C GPIO7=${Number(lit)}`)));
				const { segment } = history.recorder.status(false);
				assert.ok(segment.done && !segment.full);
				const rows = [];
				for (let i = 0; i * 512 < segment.count; i++)
					rows.push(...history.recorder.chunk(segment.id, i).rows);
				assert.equal(rows.length, segment.count);
				for (const i of [1, 2]) {
					assert.ok(rows.some(row => row[i] !== null && row[i] < 0.2));
					assert.ok(rows.some(row => row[i] > 3));
				}
				// D0 and D1 are selected explicitly for this test only, after capture.
				const frames = decode(rows, segment.end, { protocol: 'i2c', x: 1, y: 2, threshold: 1.65 });
				assert.equal(frames.length, 4);
				for (const [i, f] of frames.entries()) {
					if (i % 2 === 0) {
						assert.deepEqual([f.label, f.data, f.check], ['0x44 写 ACK', '2C 06', 'A A A']);
						continue;
					}
					assert.equal(f.label, '0x44 读 ACK');
					assert.equal(f.check, 'A A A A A A N');
					const bytes = f.data.split(' ').map(n => Number.parseInt(n, 16));
					assert.equal(bytes.length, 6);
					assert.equal((checkWord(...bytes.slice(0, 3)) * 175 / 65535 - 45).toFixed(2), value.toFixed(2));
					assert.equal((checkWord(...bytes.slice(3)) * 100 / 65535).toFixed(2), '45.00');
				}
				t.diagnostic(JSON.stringify({ value, ma: state.leds[0].ma, samples: segment.count, frames: frames.length }));
			}
		}
		finally { clock.stop(); }
		assert.deepEqual(changes, []);
		assert.deepEqual(target, baseline);
		const meter = target.parts.find(p => p.OtherProperty['Cosim Instrument']);
		meter.OtherProperty.Value = ' ';
		assert.deepEqual((await view.preflight()).issues, [{ code: 'empty-value', ref: meter.Designator, property: 'Value' }]);
		await assert.rejects(start(), /值.*为空/);
		assert.equal(clock.running, false);
		assert.deepEqual(changes, []);
	});

	test('实图原位换绑 C3 → S3 → C3 · 每次重新读回图页、执行固件、采集实际电压', async (t) => {
		const { page, target, changes, original } = replay(t);
		const baseline = structuredClone(target);
		const bank = new FirmwareBank();
		let view = await transferPage(page, true);
		const asset = async name => new Uint8Array(readFileSync(`dist/${name}`));
		const { rows, models } = bindingState(view.raw);
		const automatic = Object.fromEntries(rows.map(row => [row.uid, row.choice]));
		const uid = view.board.mcu.uid;
		const model = models.find(m => m.id === 'espressif.s3.virtual.v1');
		const roles = { VDD: '1', EN: '2', GND: '9', EP: '19', IO8: '4', IO9: '5', IO38: '6' };
		const pins = Object.fromEntries(model.pins.filter(p => roles[p.role]).map(p => [p.number, roles[p.role]]));
		const alternate = { ...automatic, [uid]: { profile: model.id, pins } };
		for (const [bindings, file, led] of [[null, 'thermal.bin', 7], [alternate, 'thermal-s3.bin', 38], [automatic, 'thermal.bin', 7]]) {
			if (bindings) {
				await applyBindings(page, view, compileBindings(view.raw, bindings), bindings, true);
				original();
				view = await transferPage(page, true);
			}
			const { board } = view;
			assert.equal(board.mcu.uid, uid);
			assert.deepEqual([...board.gpio.keys()].sort((a, b) => a - b), led === 38 ? [8, 9, 38] : [5, 6, 7]);
			assert.deepEqual(view.clips.map(c => c.channel).sort(), ['D0', 'D1', 'GND']);
			assert.ok((await view.preflight()).ok);
			bank.prepare(board);
			assert.equal(bank.images.size, 0, '换芯必须卸载原固件');
			const wrong = await asset(led === 38 ? 'thermal.bin' : 'thermal-s3.bin');
			assert.throws(() => targets.bind(board.mcu, file, wrong), /不匹配/);
			const image = targets.bind(board.mcu, file, await asset(file));
			bank.bind(board.mcu, image);
			const history = new Observation();
			history.bind(view.source, board);
			const clock = new Acceptance(history);
			try {
				await clock.start(view, image, asset, new Map());
				for (const [value, lit] of [[22.5, false], [30, true], [28, false]]) {
					clock.set(board.sensors[0].ref, 'temperature', value);
					history.recorder.request(200);
					const state = await clock.advance(200000);
					const port = state.pins.find(p => p.io === led);
					const lamp = state.leds[0];
					assert.equal(lamp.lit, lit);
					assert.equal(port.mode, '输出');
					assert.ok(Math.abs(port.volts - (lit ? 3.195 : 0)) < 0.01);
					assert.ok(Math.abs(lamp.ma - (lit ? 3.514 : 0)) < 0.01);
					assert.ok(state.log.some(line => line.includes(`THERMO: T=${value.toFixed(2)} C GPIO${led}=${Number(lit)}`)));
					const { segment } = history.recorder.status(false);
					assert.ok(segment.done && !segment.full);
					const samples = [];
					for (let i = 0; i * 512 < segment.count; i++)
						samples.push(...history.recorder.chunk(segment.id, i).rows);
					const frames = decode(samples, segment.end, { protocol: 'i2c', x: 1, y: 2, threshold: 1.65 });
					assert.ok(frames.some(f => f.label === '0x44 写 ACK' && f.data === '2C 06'));
					const reads = frames.filter(f => f.label === '0x44 读 ACK' && f.check === 'A A A A A A N');
					assert.ok(reads.length);
					const bytes = reads.at(-1).data.split(' ').map(n => Number.parseInt(n, 16));
					assert.equal((checkWord(...bytes.slice(0, 3)) * 175 / 65535 - 45).toFixed(2), value.toFixed(2));
					assert.equal((checkWord(...bytes.slice(3)) * 100 / 65535).toFixed(2), '45.00');
					t.diagnostic(JSON.stringify({ file, value, led, volts: port.volts, ma: lamp.ma, reads: reads.length }));
					if (lit && led === 38) {
						clock.set('R3', 'ohms', 1000);
						const loaded = await clock.advance(1000);
						assert.ok(Math.abs(loaded.leds[0].ma - 1.25) < 0.01);
						assert.ok(Math.abs(loaded.pins.find(p => p.io === 38).volts - 3.263) < 0.01);
						clock.set('R3', 'ohms', 330);
					}
				}
			}
			finally { clock.stop(); }
		}
		assert.deepEqual(changes, [target.map.mcu, target.map.mcu]);
		const anchor = object => object.parts.find(p => p.PrimitiveId === object.map.mcu);
		anchor(target).OtherProperty = anchor(baseline).OtherProperty;
		assert.deepEqual(target, baseline);
	});
}


test('在线导入重新排列导线时，保持既有电源位号与导线绑定', () => {
	const power = { model: 'V', uid: '@V6', ref: 'V6', x: 10, y: 20, rotation: 0, anchors: [[10, 20]] };
	const ground = { model: 'G', uid: '@GND5', ref: 'GND5', x: 40, y: 50, rotation: 0, anchors: [[40, 50]] };
	const placed = [
		{ model: 'Rail', uid: '@V5', ref: 'V5', x: 10, y: 20 },
		{ model: 'Ground', uid: '@GND6', ref: 'GND6', x: 40, y: 50 },
	];
	assert.deepEqual(savedSupplies([ground, power], placed).map(d => d.uid), ['@GND6', '@V5']);
	assert.deepEqual(savedSupplies([ground, power], [{ ...placed[0], x: 11 }, placed[1]]), [ground, power]);

	const rail = { line: [10, 20, 30, 20], net: '3V3' };
	const returnWire = { line: [10, 50, 40, 50], net: 'GND' };
	const state = JSON.stringify([['rail-id', canonicalWire(rail)], ['ground-id', canonicalWire(returnWire)]]);
	const original = [rail, returnWire];
	const permuted = [returnWire, rail];
	assert.deepEqual(savedWireOrder(permuted, ['rail-id', 'ground-id'], state), original);
	const edited = [{ ...returnWire, line: [10, 50, 30, 50] }, rail];
	assert.equal(savedWireOrder(edited, ['rail-id', 'ground-id'], state), edited);
});
