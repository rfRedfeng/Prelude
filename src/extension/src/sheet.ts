import type { Component, SymbolInstance } from './board.ts';
import { convert } from './board.ts';

export async function readPage() {
	const page = await eda.dmt_SelectControl.getCurrentDocumentInfo();
	if (!page?.tabId || !page.uuid || page.documentType !== 1)
		throw new Error('请打开单页普通原理图');
	return page;
}

export async function readRawPage(uuid: string, byReference = false) {
	const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
	const parent = pages.find(p => p.uuid === uuid)?.parentSchematicUuid;
	if (!parent || pages.filter(p => p.parentSchematicUuid === parent).length !== 1)
		throw new Error('当前只支持单页原理图。请在同一工程使用独立的单页原理图。');
	const file = await eda.sch_ManufactureData.getNetlistFile('cosim', 'JLCEDA' as ESYS_NetlistType);
	if (!file)
		throw new Error('无法导出 JLCEDA 网表');
	const { components } = JSON.parse(await file.text());
	if (!components)
		throw new Error('未取得器件网表');
	const symbols: SymbolInstance[] = [];
	const devices = new Map<string, { libraryUuid: string; uuid: string; subpart?: string }>();
	for (const p of await eda.sch_PrimitiveComponent.getAll('part' as ESCH_PrimitiveComponentType, false)) {
		const id = p.getState_PrimitiveId();
		const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(id);
		const device = p.getState_Component?.();
		let uid = p.getState_UniqueId() || '';
		const ref = p.getState_Designator() || '';
		if (byReference && (!uid || !Object.hasOwn(components, uid)) && ref) {
			const matches = Object.keys(components).filter(key => components[key]?.props?.Designator === ref);
			if (matches.length === 1) uid = matches[0];
			else if (matches.length > 1) throw Error(ref + ' · 网表位号不唯一，请先重新编号');
			else uid ||= 'sheet-' + id; // virtual devices may be omitted from the production netlist
		}
		if (byReference && (!uid || symbols.some(s => s.uid === uid)))
			throw Error(ref + ' · 缺少唯一实例标识');
		if (device?.libraryUuid && device.uuid)
			devices.set(uid, { libraryUuid: device.libraryUuid, uuid: device.uuid, subpart: p.getState_SubPartName?.() });
		symbols.push({
			id,
			uid, ref,
			x: p.getState_X(),
			y: p.getState_Y(),
			rotation: p.getState_Rotation(),
			mirror: p.getState_Mirror(),
			pins: (pins || []).map(pin => ({
				number: String(pin.getState_PinNumber()),
				x: pin.getState_X(),
				y: pin.getState_Y(),
			})),
		});
	}
	const wires = (await eda.sch_PrimitiveWire.getAll()).map(w => ({ line: w.getState_Line(), net: w.getState_Net() ?? '' }));
	return { symbols, components: components as Record<string, Component>, wires, devices };
}

export async function readBoard(uuid: string) {
	const { symbols, components, wires } = await readRawPage(uuid);
	return convert(symbols, components, wires);
}
