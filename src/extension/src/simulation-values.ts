import type { Part } from './board.ts';

type Attributes = Record<string, string | boolean | number>;

// The host accepts many system parts with no Value key. It can reject an
// explicit blank before the extension sees a simulation start event.
function blank(props?: Attributes) {
	return props && Object.hasOwn(props, 'Value') && !String(props.Value ?? '').trim();
}

export class EmptyValues extends Error {
	readonly refs: string[];
	constructor(refs: string[]) {
		super(`${refs.join('、')} 的“值”为空，会阻止仿真 ERC。请补全型号或从原图更新仿真页。`);
		this.refs = refs;
	}
}

export function emptyValueRefs(items: ISCH_PrimitiveComponent[]) {
	return items.filter(item => blank(item.getState_OtherProperty())).map(p => p.getState_Designator() || p.getState_PrimitiveId());
}

export function checkValues(items: ISCH_PrimitiveComponent[]) {
	const refs = emptyValueRefs(items);
	if (refs.length)
		throw new EmptyValues(refs);
}

// Only for newly placed copies. Keep user values, use the source bill of
// materials before the selected model, and never infer electrical parameters.
export function copyValue<T extends Attributes>(attrs: T, part: Pick<Part, 'props'> | undefined, model?: string) {
	if (!blank(attrs))
		return attrs;
	const candidates = [part?.props.Value, part?.props['Manufacturer Part'], part?.props['Supplier Part'], model];
	const value = candidates.find(v => typeof v === 'string' && v.trim() && v.length <= 255);
	return value ? { ...attrs, Value: value } : attrs;
}
