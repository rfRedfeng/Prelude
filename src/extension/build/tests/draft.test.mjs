import assert from 'node:assert/strict';
import test from 'node:test';
import { Draft } from '../../src/draft.ts';

const original = globalThis.eda;

function editor(t) {
	const raw = {
		symbols: [{ id: 'r', uid: 'instance', ref: 'R12', x: 10, y: 20, rotation: 90, mirror: true, pins: [{ number: 'A', x: 10, y: 30 }] }],
		components: { instance: { props: { Value: '4k7', Symbol: 'symbol' } } },
		devices: new Map([['instance', { libraryUuid: 'library', uuid: 'device', subpart: 'A' }]]),
		wires: [{ line: [10, 30, 40, 30], net: 'SCL' }],
	};
	const parts = new Map();
	const wires = new Map();
	const frame = { getState_ComponentType: () => 'sheet', getState_PrimitiveId: () => 'frame' };
	const state = { project: 'project', tabId: 'target', frame, parts, wires, raw, extra: [], writes: 0 };
	let seq = 0;
	function primitive(map, init) {
		state.writes++;
		const id = String(++seq);
		const item = { ...init, getState_PrimitiveId: () => id };
		for (const key of Object.keys(init)) item[`getState_${key}`] = () => item[key];
		map.set(id, item);
		return item;
	}
	function remove(map) {
		return async (ids) => {
			state.writes++;
			return ids.every(id => map.delete(id));
		};
	}
	t.after(() => {
		globalThis.eda = original;
	});
	globalThis.eda = {
		dmt_Project: { getCurrentProjectInfo: async () => ({ uuid: state.project }) },
		dmt_SelectControl: { getCurrentDocumentInfo: async () => ({ documentType: 9, tabId: state.tabId }) },
		sch_PrimitiveComponent: {
			getAll: async () => [state.frame, ...parts.values()],
			create: async (Component, X, Y, SubPartName, Rotation, Mirror, AddIntoBom, AddIntoPcb) => primitive(parts, {
				ComponentType: 'part',
				Component,
				X,
				Y,
				SubPartName,
				Rotation,
				Mirror,
				AddIntoBom,
				AddIntoPcb,
				Symbol: { uuid: 'symbol' },
				Designator: '',
				OtherProperty: { Value: '100', description: 'abcdef'.repeat(45) },
			}),
			modify: async (id, { designator, otherProperty }) => {
				state.writes++;
				const part = parts.get(id);
				if (designator)
					part.Designator = designator;
				part.OtherProperty = { ...otherProperty };
				return part;
			},
			getAllPinsByPrimitiveId: async () => [{ getState_PinNumber: () => 'A', getState_X: () => 10, getState_Y: () => state.y ?? 30 }],
			delete: remove(parts),
		},
		sch_PrimitiveWire: {
			getAll: async () => [],
			get: async ids => ids.map(id => wires.get(id)),
			create: async (Line, Net) => primitive(wires, { Line, Net }),
			delete: remove(wires),
		},
		sch_PrimitiveAttribute: {
			getAll: async () => ['frame', ...parts.keys(), ...wires.keys(), ...state.extra].map(id => ({ getState_Key: () => 'Relevance', getState_ParentPrimitiveId: () => id })),
		},
	};
	state.draft = () => new Draft(raw, 'project', 'source', 'target', 'frame');
	return state;
}

test('草稿复制原库、子件、镜像、位号、数值、导线，重开只读，撤回保留图框', async (t) => {
	const state = editor(t);
	const draft = state.draft();
	await draft.show();
	const part = state.parts.get(draft.bodies.get('instance'));
	assert.equal(part.OtherProperty.CosimDraft, 'source');
	assert.equal(part.OtherProperty.Value, '4k7');
	assert.ok(Number(part.OtherProperty.CosimDraftIndex) > 1);
	assert.deepEqual([...state.wires.values()][0].Line, [[10, 30, 40, 30]]);
	const writes = state.writes;
	const reopened = state.draft();
	await reopened.show();
	assert.equal(state.writes, writes);
	assert.deepEqual(reopened.bodies, draft.bodies);
	await reopened.withdraw();
	assert.equal(state.parts.size + state.wires.size, 0);
	assert.equal(await reopened.active(), true);
});

test('草稿被改动、换页、外来导线或属性均阻止撤回', async (t) => {
	for (const change of [
		s => s.project = 'else',
		s => s.tabId = 'source',
		s => s.frame = { ...s.frame, getState_PrimitiveId: () => 'other' },
		s => s.extra.push('unknown'),
		() => globalThis.eda.sch_PrimitiveText = { getAll: async () => [{}] },
		s => s.y = 29,
		s => Array.from(s.wires.values())[0].Net = 'SDA',
		s => Array.from(s.wires.values())[0].Line = [[10, 30, 41, 30]],
		s => s.wires.clear(),
		(s, p) => p.OtherProperty.CosimDraft = 'else',
		(s, p) => p.OtherProperty.Value = '20k',
		(s, p) => p.OtherProperty.comment = '用户改动',
		(s, p) => p.Rotation = 0,
		(s, p) => p.Component.uuid = 'unrelated',
		(s, p) => s.parts.set('other', p),
	]) {
		const s = editor(t);
		const draft = s.draft();
		await draft.show();
		const writes = s.writes;
		change(s, s.parts.get(draft.bodies.get('instance')));
		await assert.rejects(draft.withdraw());
		assert.equal(s.writes, writes);
	}
});

test('getAll 漏报的独立导线阻止创建，失败回读只回滚本次新增', async (t) => {
	const state = editor(t);
	state.extra.push('old');
	await assert.rejects(state.draft().show(), /额外导线/);
	assert.equal(state.writes, 0);
	state.extra.pop();
	state.y = 66;
	await assert.rejects(state.draft().show(), /引脚/);
	assert.equal(state.parts.size + state.wires.size, 0);
});

test('撤回器件失败时，保持原组件并恢复已经删掉的线和索引', async (t) => {
	const state = editor(t);
	const draft = state.draft();
	await draft.show();
	const oldIds = [...state.parts.keys()];
	globalThis.eda.sch_PrimitiveComponent.delete = async () => false;
	await assert.rejects(draft.withdraw(), /器件撤回失败/);
	assert.equal(state.wires.size, 1);
	assert.deepEqual([...state.parts.keys()], oldIds);
	await state.draft().verify();
});

test('工程短 ID 创建时解析系统目录，回读仍须是原器件和原脚位', async (t) => {
	const s = editor(t);
	const local = { libraryUuid: 'system', uuid: 'a'.repeat(16), subpart: 'A' };
	const entry = { libraryUuid: 'system', uuid: 'b'.repeat(32), name: 'DEMO' };
	s.raw.devices.set('instance', local);
	Object.assign(s.raw.components.instance.props, { 'Device': local.uuid, 'Supplier Part': 'C123', 'Manufacturer Part': 'DEMO' });
	const sdk = globalThis.eda;
	let lookups = 0;
	sdk.lib_LibrariesList = { getSystemLibraryUuid: () => 'system' };
	sdk.lib_Device = {
		getByLcscIds: (code) => {
			assert.equal(code, 'C123');
			lookups++;
			return [entry];
		},
	};
	const create = sdk.sch_PrimitiveComponent.create;
	sdk.sch_PrimitiveComponent.create = (dev, x, y, sub, angle, ...rest) => {
		assert.deepEqual(dev, { libraryUuid: 'system', uuid: entry.uuid });
		assert.equal(angle, 270);
		return create(local, x, y, sub, 360 - angle, ...rest);
	};
	await s.draft().show();
	await s.draft().show();
	assert.equal(lookups, 1);
	assert.equal(s.raw.devices.get('instance'), local);
	assert.equal(s.raw.components.instance.props.Device, local.uuid);
	const [placed] = s.parts.values();
	placed.Component = entry;
	await assert.rejects(s.draft().verify(), /仿真草稿/);
});

test('系统目录不存在、歧义、异库或料号不一致时不尝试放置，原图仍可修正', async (t) => {
	const s = editor(t);
	const local = { libraryUuid: 'system', uuid: 'd'.repeat(16) };
	s.raw.devices.set('instance', local);
	const entry = { libraryUuid: 'system', uuid: 'e'.repeat(32), name: 'PART' };
	Object.assign(s.raw.components.instance.props, { 'Device': local.uuid, 'Supplier Part': 'C810', 'Manufacturer Part': 'PART' });
	globalThis.eda.lib_LibrariesList = { getSystemLibraryUuid: () => 'system' };
	for (const entries of [[], [entry, entry], [{ ...entry, libraryUuid: 'other' }], [{ ...entry, otherProperty: { 'Supplier Part': 'C900' } }]]) {
		globalThis.eda.lib_Device = { getByLcscIds: () => entries };
		await assert.rejects(s.draft().show(), /R12 无法唯一定位/);
	}
	assert.equal(s.writes, 0);
});
