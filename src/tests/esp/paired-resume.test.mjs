import assert from 'node:assert/strict';
import test from 'node:test';
import { symbols } from '../../extension/build/tests/fixture.mjs';
import { dividerPage, powerOnlyPage } from '../../extension/build/tests/standalone-pages.mjs';
import { compileBindings } from '../../extension/src/bindings.ts';
import { convert } from '../../extension/src/board.ts';
import { plan } from '../../extension/src/devices.ts';
import { FlashUnavailable } from '../../extension/src/flash-store.ts';
import { canonicalWire, layout, NativePage, pack, transferPage } from '../../extension/src/native.ts';
import { rememberPair, reopenPair } from '../../extension/src/paired-resume.ts';

const wrap = item => Object.fromEntries(Object.keys(item).map(k => ['getState_' + k, () => item[k]]));

// Only read methods are provided. Opening the source document, editing the
// drawing or requiring the library would all fail on this mock desktop.
function drawing(t, manual = false, page = powerOnlyPage()) {
  const raw = {
    symbols: symbols(page),
    components: page.components,
    wires: page.wires.map(([line, net]) => ({ line, net })),
    devices: new Map([['u', { libraryUuid: 'private-library' }]]),
  };
  const { uid } = raw.symbols[0];
  const part = raw.components[uid];
  part.props.Comment = 'private-note';
  part.props.Value = 'private-note';
  raw.symbols[0].extra = 'private-anchor';
  raw.wires[0].other = 'private-note';
  Object.values(part.pinInfoMap)[0].other = 'private-note';
  const original = convert(raw.symbols, raw.components, raw.wires);
  const bindings = manual ? { [uid]: {
    profile: original.mcu.profile,
    pins: Object.fromEntries(raw.symbols[0].pins.map(({ number }) => [number, number])),
  } } : undefined;
  const board = manual ? compileBindings(raw, bindings) : original;
  board.pinSimulation = true;
  const design = plan(board);
  const wires = design.wires.map(({ net, line }, i) => ({ PrimitiveId: 'wire' + i, Net: net, Line: line }));
  const map = {
    source: 'original', target: 'target@proj', project: 'proj', frame: 'frame', mcu: 'main',
    bodies: design.devices.map(d => ({ uid: d.uid, body: d.ref })),
    wires: wires.map(w => w.PrimitiveId),
    wireState: JSON.stringify(design.wires.map((wire, i) => [wires[i].PrimitiveId, canonicalWire(wire)]).sort()),
    layout: layout(board, raw), bindings,
  };
  const view = new NativePage(map, board, design);
  view.raw = raw;
  const symbol = raw.symbols[0];
  const parts = [{
    ComponentType: 'part', PrimitiveId: map.mcu, Designator: symbol.ref,
    Component: { uuid: part.props.Device }, Symbol: { uuid: part.props.Symbol },
    X: symbol.x, Y: symbol.y,
    OtherProperty: { CosimUID: uid, 'Sim Model Title': 'PRV', 'Cosim Runtime': board.mcu.model, ...pack(map) },
    pins: symbol.pins.map(({ number, x, y }) => ({
      PinNumber: number, PinName: Object.values(part.pinInfoMap).find(p => p.number === number).name, X: x, Y: y,
    })),
  }, ...design.devices.map(d => ({
    ComponentType: 'part', PrimitiveId: d.ref, Designator: d.ref, X: d.x, Y: d.y, Rotation: (360 - d.rotation) % 360, Mirror: false,
    Component: {}, Symbol: {},
    OtherProperty: { CosimUID: d.uid, 'Sim Model Title': { V: 'Rail', G: 'Ground', R: 'Resistor' }[d.model], Value: d.value ?? d.ref, 'Voltage[V]': d.value },
    pins: d.anchors.map(([X, Y], i) => ({ PinNumber: String(i + 1), PinName: '', X, Y })),
  }))];
  const frame = { PrimitiveId: map.frame, ComponentType: 'sheet' };
  const tabs = [{ tabId: map.target, documentType: 9 }];
  const old = globalThis.eda;
  globalThis.eda = {
    dmt_Project: { getCurrentProjectInfo: () => ({ uuid: 'proj' }) },
    dmt_SelectControl: { getCurrentDocumentInfo: () => undefined },
    dmt_EditorControl: { getSplitScreenTree: () => ({ tabs }) },
    sch_PrimitiveComponent: {
      getAll: kind => (kind ? parts : [frame, ...parts]).map(wrap),
      getAllPinsByPrimitiveId: id => parts.find(p => p.PrimitiveId === id).pins.map(wrap),
    },
    sch_PrimitiveWire: {
      get: ids => wires.filter(w => ids.includes(w.PrimitiveId)).map(wrap),
      getAll: () => wires.map(wrap),
    },
  };
  t.after(() => { globalThis.eda = old; });
  const records = new Map();
  const store = {
    async read(key) { return records.get(key); },
    async write(key, value) { records.set(key, value); },
  };
  return { parts, wires, map, view, store, records, tabs, frame };
}

for (const manual of [false, true]) {
  test('从本地恢复配对，重新校验仿真页接线和引脚，保留' + (manual ? '手动' : '自动') + '绑定', async t => {
    const { parts, wires, view, store, records } = drawing(t, manual);
    const before = structuredClone({ parts, wires });
    await rememberPair(view, store);
    const [key, record] = [...records][0];
    assert.equal(JSON.parse(key)[0], 'paired-page-v1');
    assert.doesNotMatch(await new Blob([record.bytes]).text(), /private-|devices|Comment/);
    const opened = await reopenPair(store);
    assert.equal(opened.board.pinSimulation, true);
    assert.equal(opened.board.mcu.uid, view.board.mcu.uid);
    assert.deepEqual(opened.board.mcu.physical, view.board.mcu.physical);
    assert.deepEqual(opened.board.mcu.nets, view.board.mcu.nets);
    assert.equal(opened.raw.devices.size, 0);
    assert.deepEqual({ parts, wires }, before);
  });
}

test('独立页和缺少原图时不缓存，缺记录、无法访问、原图布局不符均拒绝恢复', async t => {
  const { view, store, records } = drawing(t);
  await rememberPair({ map: { direct: true }, raw: view.raw }, store);
  await rememberPair({ map: view.map }, store);
  assert.equal(records.size, 0);
  await assert.rejects(reopenPair(store), /回原图重新转换/);
  await assert.rejects(reopenPair({ read: async () => { throw new FlashUnavailable(); } }), FlashUnavailable);
  view.raw.symbols[0].x += 100;
  await rememberPair(view, store);
  await assert.rejects(reopenPair(store), /布局.*回原图重新转换/);
});

test('分压器恢复保留电阻值，芯片备注不落盘，修改实图阻值会拒绝恢复', async t => {
  const { view, store, parts } = drawing(t, false, dividerPage());
  await rememberPair(view, store);
  const opened = await reopenPair(store);
  assert.deepEqual(opened.board.resistors.map(p => p.ohms), [330, 330]);
  assert.equal(opened.board.mcu.props.Value, undefined);
  parts.find(item => item.Designator === 'R1').OtherProperty.Value = '1kΩ';
  await assert.rejects(reopenPair(store), /阻值.*回原图重新转换/);
});

test('重开时拒绝换页、重复标记、改绑定和改动器件、端点、导线', async t => {
  const { view, store, parts, wires, map, frame, tabs } = drawing(t);
  await rememberPair(view, store);
  const changed = async (obj, field, value) => {
    const prior = obj[field];
    obj[field] = value;
    await assert.rejects(reopenPair(store), /回原图重新转换/);
    obj[field] = prior;
  };
  await changed(frame, 'PrimitiveId', 'other');
  await changed(tabs[0], 'tabId', 'other@proj');
  await changed(parts[1], 'OtherProperty', parts[0].OtherProperty);
  await changed(parts[0], 'OtherProperty', { ...parts[0].OtherProperty, ...pack({ ...map, bindings: {} }) });
  await changed(parts[0].OtherProperty, 'Cosim Runtime', 'different');
  await changed(parts[0], 'X', parts[0].X + 100);
  await changed(parts[0].pins[7], 'Y', 7900);
  await changed(parts[1].pins[0], 'X', 7030);
  await changed(wires[0], 'Line', [0, 1, 100, 1]);
  await changed(wires[0], 'PrimitiveId', 'different');
  await reopenPair(store);
});

test('多个页签且系统未返回当前页标识时，用图框、映射与工程确认，跨工程拒绝', async t => {
  const { view, store, tabs, map, parts } = drawing(t);
  tabs.push({ tabId: 'another@proj', documentType: 9 });
  await rememberPair(view, store);
  await reopenPair(store);
  Object.assign(parts[0].OtherProperty, pack({ ...map, project: '@portable', target: 'target' }));
  await reopenPair(store);
  Object.assign(parts[0].OtherProperty, pack({ ...map, project: 'unknown' }));
  await assert.rejects(reopenPair(store), /回原图重新转换/);
});

function openedDrawing(t, source = false) {
  const data = drawing(t);
  const {parts, map, view, tabs} = data;
  const {symbols, components, wires: sourceWires} = view.raw;
  const sdk = globalThis.eda;
  const page = {uuid: map.source, parentProjectUuid: map.project, documentType: 1, tabId: map.source + '@' + map.project};
  tabs.push({documentType: 1, tabId: page.tabId});
  const visits = [];
  // Reproduce a portable import and an editor returning the source in reverse order.
  Object.assign(parts[0].OtherProperty, pack({...map, project: '@portable', target: 'target'}));
  for (const part of parts) part.AddIntoBom = true;
  const original = () => symbols.map(s => wrap({ComponentType: 'part', PrimitiveId: s.id, UniqueId: s.uid,
    Designator: s.ref, X: s.x, Y: s.y, Rotation: s.rotation, Mirror: s.mirror}));
  sdk.dmt_SelectControl.getCurrentDocumentInfo = () => source ? page : undefined;
  sdk.dmt_EditorControl.activateDocument = id => {
    assert.ok(tabs.some(t => t.tabId === id));
    visits.push(id);
    source = id === page.tabId;
    return true;
  };
  sdk.dmt_Schematic = { getAllSchematicPagesInfo: () => [{uuid: page.uuid, parentSchematicUuid: 'doc'}] };
  sdk.sch_ManufactureData = { getNetlistFile: () => new Blob([JSON.stringify({components})]) };
  sdk.lib_LibrariesList = { getSystemLibraryUuid: () => 'system' };
  for (const kind of ['Arc', 'Rectangle', 'Object', 'Bus', 'Circle', 'Polygon', 'Text'])
    sdk['sch_Primitive' + kind] = {getAll: () => []};
  const target = {...sdk.sch_PrimitiveComponent};
  const lines = sdk.sch_PrimitiveWire.getAll;
  sdk.sch_PrimitiveComponent.getAll = kind => !source ? target.getAll(kind) : kind ? original() :
    [...original(), wrap({ComponentType: 'sheet', PrimitiveId: 'source-frame'})];
  sdk.sch_PrimitiveComponent.getAllPinsByPrimitiveId = id => !source ? target.getAllPinsByPrimitiveId(id) :
    symbols.find(s => s.id === id).pins.map(p => wrap({PinNumber: p.number, X: p.x, Y: p.y}));
  sdk.sch_PrimitiveWire.getAll = () => !source ? lines() :
    [...sourceWires].reverse().map(w => wrap({Net: w.net, Line: w.line}));
  t.mock.method(globalThis, 'setTimeout', fn => fn());
  return {...data, page, visits};
}

test('导入后电源导线乱序，更新和重开保留原位号、物理锚点和导线 ID，不写入目标图', async t => {
  const {parts, wires, map, view, store, page} = openedDrawing(t, true);
  const before = structuredClone({parts, wires});
  const paired = await transferPage(page, true);
  assert.deepEqual(paired.map, JSON.parse(JSON.stringify(map)));
  assert.deepEqual(paired.design.devices, view.design.devices);
  assert.deepEqual(paired.design.wires.map(canonicalWire), view.design.wires.map(canonicalWire));
  await rememberPair(paired, store);
  assert.deepEqual((await reopenPair(store)).design.devices, view.design.devices);
  assert.deepEqual({parts, wires}, before);

  const g = parts.find(p => p.Designator === 'GND3');
  const other = parts.find(p => p.Designator === 'GND4');
  for (const [item, key, changed] of [[g, 'X', g.X + 1], [g, 'Rotation', 90], [g, 'Mirror', true],
    [g, 'Designator', 'GND99'], [g.OtherProperty, 'CosimUID', '@GND99'], [g.OtherProperty, 'Sim Model Title', 'Rail'],
    [g.pins[0], 'X', g.X + 1], [other, 'X', g.X], [wires[0], 'Net', 'GND']]) {
    const prior = item[key];
    item[key] = changed;
    await assert.rejects(reopenPair(store), /回原图重新转换/);
    item[key] = prior;
  }
  assert.deepEqual((await reopenPair(store)).design.devices, view.design.devices);
});

test('双击显式请求时，无缓存或 Flash 不可用可只读核对同工程已打开的原图', async t => {
  const {parts, wires, view, visits, map, page, records, store} = openedDrawing(t);
  delete globalThis.eda.lib_LibrariesList;
  const before = structuredClone({parts, wires});
  const unavailable = {read() { throw new FlashUnavailable('无权限'); }};
  await assert.rejects(reopenPair(unavailable), FlashUnavailable);
  await assert.rejects(reopenPair(store), /配对记录/);
  assert.deepEqual(visits, []);
  for (const storage of [store, unavailable]) {
    const current = await reopenPair(storage, true);
    assert.deepEqual(visits.splice(0), [page.tabId, map.target]);
    assert.deepEqual(current.design.devices, view.design.devices);
    assert.deepEqual(current.design.wires.map(canonicalWire), view.design.wires.map(canonicalWire));
    assert.equal(current.raw.devices.size, 0);
    assert.equal(current.board.pinSimulation, true);
    assert.equal(records.size, 0);
    assert.deepEqual({parts, wires}, before);
  }
});

test('错工程或未打开配对原图时给出操作指引，错误缓存及非 Flash 错误禁止回退', async t => {
  const {tabs, visits, store, view, records} = openedDrawing(t);
  const unavailable = {read() { throw new FlashUnavailable('无权限'); }};
  tabs[1].tabId = 'original@other';
  await assert.rejects(reopenPair(unavailable, true), /先打开同工程.*双击主控/);
  tabs[1].tabId = 'original@proj';
  for (const invalid of [{name: 'broken'}, {name: 'paired-page-v1', bytes: new Uint8Array([123])}])
    await assert.rejects(reopenPair({read: () => invalid}, true), /回原图重新转换/);
  await assert.rejects(reopenPair({read() { throw new Error('损坏'); }}, true), /损坏/);
  await rememberPair(view, store);
  assert.equal((await reopenPair(store, true)).board.mcu.uid, view.source.mcu.uid);
  const saved = [...records.values()][0];
  const data = JSON.parse(await new Blob([saved.bytes]).text());
  data.identity = 'foreign';
  saved.bytes = new TextEncoder().encode(JSON.stringify(data));
  await assert.rejects(reopenPair(store, true), /配对标记/);
  assert.deepEqual(visits, []);
});

test('只读恢复遇错仍返回配对页，拒绝原图和目标的接线、身份、锚点变化', async t => {
  const {parts, wires, view, visits, map, page, store} = openedDrawing(t);
  const wire = view.raw.wires[0];
  for (const [obj, key, changed] of [[page, 'parentProjectUuid', 'other'],
    [view.raw.symbols[0], 'x', 888], [wire, 'line', [...wire.line, ...wire.line.slice(0, 2), wire.line[0], 888]],
    [wires[0], 'Net', 'GND'], [parts[1], 'X', 999], [parts[1].pins[0], 'Y', -999]]) {
    const old = obj[key];
    obj[key] = changed;
    await assert.rejects(reopenPair(store, true), /回原图重新转换/, key);
    obj[key] = old;
    assert.deepEqual(visits.splice(0), [page.tabId, map.target]);
  }
  const activate = globalThis.eda.dmt_EditorControl.activateDocument;
  globalThis.eda.dmt_EditorControl.activateDocument = id => {
    if (id === map.target) Object.assign(parts[0].OtherProperty, pack({...map, bindings: {}}));
    return activate(id);
  };
  await assert.rejects(reopenPair(store, true), /更换绑定/);
});
