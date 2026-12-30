import type { CatalogPart } from './lab-parts.ts';
import { asset } from './firmware-files.ts';
import { instrumentProperties, logic, scope } from './instrument-library.ts';
import { labParts, legacyDisplayParts } from './lab-parts.ts';

type SystemPart = 'LED' | 'V' | 'G' | 'R' | 'SW';
export type Placement = [string, CatalogPart | SystemPart, number, number, number?, string?];
export type ExampleId = 'pwm' | 'displays' | 'buses';

interface Pin { number: string; x: number; y: number }
interface SavedPart {
	ref: string;
	model: string;
	x: number;
	y: number;
	rotation: number;
	value?: string;
	pins: Pin[];
}
interface Layout {
	elements: SavedPart[];
	routes: { net: string; line: number[][] }[];
}

function matches(part: SavedPart, pins: Pin[]) {
	if (pins.length !== part.pins.length)
		return false;
	return pins.every(({ number, x, y }) => {
		for (let angle = part.rotation; angle > 0; angle -= 90)
			[x, y] = [-y, x];
		return part.pins.some(p => p.number === number && p.x === part.x + x && p.y === part.y + y);
	});
}

function resolvePart(part: SavedPart): CatalogPart | SystemPart {
	const { model } = part;
	switch (model) {
		case 'LED': case 'V': case 'G': case 'R': case 'SW': return model;
	}
	const meter = [logic, scope].find(m => m.model === model);
	if (meter)
		return { ...meter, category: '仪器仪表', attributes: system => instrumentProperties(meter, system) };
	// A compact display and the earlier full-size symbol have the same model.
	// Select by terminal geometry before creating anything in the host.
	const device = [...labParts, ...legacyDisplayParts].find(d => d.model === model && matches(part, d.pins));
	if (!device)
		throw new Error(`示例器件 ${part.ref} 与当前扩展库的型号或引脚不符`);
	return device;
}

export async function examplePlacement(id: ExampleId) {
	const all = JSON.parse(new TextDecoder().decode(await asset('example-layouts.json')));
	const layout: Layout = all[id];
	if (!layout?.elements?.length || !layout.routes?.length)
		throw new Error('示例图页资源不完整，请重新安装 Prelude');
	const expectedPins = new Map<string, Pin[]>();
	const parts = layout.elements.map((p): Placement => {
		if (expectedPins.has(p.ref) || ![0, 90, 180, 270].includes(p.rotation) || !Number.isFinite(p.x) || !Number.isFinite(p.y))
			throw new Error(`示例位置或位号错误 ${p.ref}`);
		expectedPins.set(p.ref, p.pins);
		return [p.ref, resolvePart(p), p.x, p.y, p.rotation, p.value];
	});
	const expected = parts.filter(([, spec]) => spec !== 'G' && spec !== 'V').length;
	return { parts, expectedPins, expected, routes: layout.routes };
}
