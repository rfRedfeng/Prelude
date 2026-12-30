import type { AnalyzerBody } from './analyzer-device.ts';
import { channels, instrumentKey } from './analyzer-device.ts';
import { isInstrumentPort, scope } from './instrument-library.ts';
import { body } from './registry.ts';

// The PRV model is only the editor's ERC carrier. A native Scope or a
// standalone PRV cannot substitute for the extension's five-pin instrument.
export function isScope(item: ISCH_PrimitiveComponent) {
	return item.getState_OtherProperty()?.[instrumentKey] === scope.model;
}

export async function readScope(item: ISCH_PrimitiveComponent): Promise<AnalyzerBody> {
	const attrs = item.getState_OtherProperty();
	const ref = item.getState_Designator() ?? '';
	const id = item.getState_PrimitiveId();
	if (!isScope(item) || !/^SC[1-9]\d*$/.test(ref) || !attrs || !isInstrumentPort(scope, attrs['Cosim Port'])
		|| attrs['Sim Model'] !== body('probe').uuid || attrs['Sim Model Title'] !== 'PRV') {
		throw new Error(`${ref} 示波器身份或仿真模型无效`);
	}
	const actual = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(id);
	if (actual?.length !== scope.pins.length)
		throw new Error(`${ref} 示波器应有 GND 和四个输入端`);
	// Use transformed pin locations and the recorder's D0…D3 slots,
	// independently of the logic analyzer's own channel assignments.
	const pins = scope.pins.map(({ name }, index) => {
		const pin = actual.find(p => String(p.getState_PinNumber()) === String(index + 1));
		if (!pin || pin.getState_PinName() !== name || !Number.isFinite(pin.getState_X()) || !Number.isFinite(pin.getState_Y()))
			throw new Error(`${ref} 示波器第 ${index + 1} 脚 ${name} 无效`);
		return { channel: channels[index], x: pin.getState_X(), y: pin.getState_Y() };
	});
	if (new Set(pins.map(p => `${p.x},${p.y}`)).size !== pins.length)
		throw new Error(`${ref} 示波器端子重叠`);
	return { id, ref, header: false, pins };
}
