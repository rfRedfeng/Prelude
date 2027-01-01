// Shared read-only parser for placement and saved-page tests (examples 01–04).
// Let the shipped extension infer all nets from the actual wires and project
// symbol pins. This does not invoke the Windows importer or validate rendering.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';

// Older exports store Y down. Only coordinates change sign. Both formats
// record the same CCW component angles returned by the schematic API.
const axis = entry => entry.yAxisDirection === 'up' ? 1 : -1;

export async function examplePage(directory, pageType = 'SCH_PAGE') {
	const title = 'Prelude-' + directory.slice(0, 2);
	const project = new URL('../../../../examples/' + directory + '/' + title + '.epro2', import.meta.url);
	const archive = await JSZip.loadAsync(await readFile(project));
	const text = await archive.file(title + '.epru').async('string');
	const sheets = [], symbols = new Map();
	let doc;
	for (const row of text.trim().split(/\r?\n/)) {
		const split = row.indexOf('||');
		const { type, id } = JSON.parse(row.slice(0, split));
		const value = JSON.parse(row.slice(split + 2, row.endsWith('|') ? -1 : undefined));
		if (type === 'DOCHEAD') {
			doc = { ...value, attrs: new Map(), components: new Map(), pins: new Map(), lines: new Map() };
			if (doc.docType === pageType) sheets.push(doc);
			if (doc.docType === 'SYMBOL') symbols.set(doc.uuid, doc);
		}
		if (type === 'ATTR') {
			if (!doc.attrs.has(value.parentId)) doc.attrs.set(value.parentId, Object.create(null));
			doc.attrs.get(value.parentId)[value.key] = value.value;
		}
		if (type === 'PIN') doc.pins.set(id, value);
		if (type === 'COMPONENT') doc.components.set(id, value);
		if (type === 'WIRE') doc.lines.set(id, []);
		if (type === 'LINE' && doc.docType === pageType)
			doc.lines.get(value.lineGroup).push([value.startX, axis(value) * value.startY, value.endX, axis(value) * value.endY]);
	}
	assert.equal(sheets.length, 1);
	const [sheet] = sheets;
	const parts = [];
	let frame;
	for (const [id, entry] of sheet.components) {
		const props = sheet.attrs.get(id);
		const symbol = symbols.get(props.Symbol);
		if (!props.Designator && !symbol.pins.size) {
			assert.equal(frame, undefined);
			frame = id;
			continue;
		}
		assert.equal(entry.isMirror, false);
		assert.equal(entry.rotation % 90, 0);
		const Y = axis(entry) * entry.y;
		const rotation = entry.rotation;
		const pins = [...symbol.pins].map(([key, pin]) => {
			const attrs = symbol.attrs.get(key);
			let dx = pin.x, dy = axis(pin) * pin.y;
			for (let angle = rotation; angle > 0; angle -= 90) [dx, dy] = [-dy, dx];
			return { PinNumber: attrs['Pin Number'], PinName: attrs['Pin Name'], X: entry.x + dx, Y: Y + dy };
		});
		parts.push({
			PrimitiveId: id, ComponentType: 'part', Designator: props.Designator, OtherProperty: props,
			Component: { uuid: props.Device }, Symbol: { uuid: props.Symbol }, Mirror: entry.isMirror,
			X: entry.x, Y, Rotation: rotation, pins,
		});
	}
	assert.ok(frame);
	const wires = [...sheet.lines].map(([id, lines]) => ({
		getState_PrimitiveId: () => id, getState_Line: () => lines, getState_Net: () => sheet.attrs.get(id)?.NET ?? '',
	}));
	const flags = parts.filter(p => !p.Designator).map(p => ({
		PrimitiveId: p.PrimitiveId, ComponentType: 'netflag', Net: p.OtherProperty['Global Net Name'],
		X: p.pins[0].X, Y: p.pins[0].Y,
	}));
	return { parts: parts.filter(p => p.Designator), flags, wires, frame: sheet.uuid, project: title };
}
