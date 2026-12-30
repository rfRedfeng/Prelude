import type { SramRequest } from './readings.ts';
import type { Choices } from './bindings.ts';
import type { Image } from './firmware.ts';
import { targets } from './firmware.ts';
import { hasLabController } from './lab-parts.ts';
import { readPage } from './sheet.ts';

export interface Request {
	id: string;
	method: 'playback' | 'status' | 'place_thermal' | 'convert' | 'bindings' | 'apply' | 'preflight' | 'firmware' | 'start' | 'advance' | 'page_debug' | 'input' | 'result' | 'stop' | 'open' | 'capture' | 'samples';
	params: {
		frame?: string;
		client?: string;
		link?: string;
		project?: string;
		source?: string;
		manual?: boolean;
		example?: string;
		offset?: number;
		size?: number;
		name?: string;
		hex?: string;
		bindings?: Choices;
		remember?: string[];
		ref?: string;
		uid?: string;
		op?: 'inspect' | 'step' | 'runToPC';
		core?: number;
		address?: number;
		value?: number;
		us?: number;
		ms?: number;
		startedAt?: string;
		id?: number;
		index?: number;
		memory?: SramRequest;
	};
}

// Only original, explicitly chosen firmware bytes cross the bridge. Nothing is
// written into the drawing, preferences or a response.
export class Upload {
	private part?: { uid: string; profile: string; name: string; bytes: Uint8Array; offset: number };
	clear() { this.part = undefined; }
	get pending() {
		const part = this.part;
		return part && { uid: part.uid, name: part.name, next: part.offset, size: part.bytes.length };
	}

	chunk(p: Request['params'], mcu: { uid: string; profile: string }): { next: number; image?: Image } {
		const { size, offset, hex, name } = p;
		if (!Number.isInteger(size) || !size || size < 0 || size > 4194304 || !Number.isInteger(offset)
			|| typeof name !== 'string' || !/^[^/\\\p{Cc}]{1,220}\.(?:bin|hex)$/iu.test(name)
			|| typeof hex !== 'string' || !hex.length || hex.length > 262144 || hex.length > size * 2 || hex.length % 2 || !/^[a-f0-9]+$/i.test(hex)) {
			throw new Error('需要不超过 4 MiB 的 .bin 或 STM32 .hex，且数据块格式正确');
		}
		if (offset === 0)
			this.part = { uid: mcu.uid, profile: mcu.profile, name, bytes: new Uint8Array(size), offset };
		const part = this.part;
		if (!part || part.uid !== mcu.uid || part.profile !== mcu.profile || offset !== part.offset || name !== part.name || size !== part.bytes.length || offset + hex.length / 2 > size)
			throw new Error('上传顺序或大小不符，请从首块重新传输');
		for (let i = 0; i < hex.length; i += 2)
			part.bytes[part.offset++] = Number.parseInt(hex.slice(i, i + 2), 16);
		if (part.offset < size)
			return { next: part.offset };
		this.clear();
		return { next: size, image: targets.bind(mcu, name, part.bytes) };
	}
}

export async function status() {
	const project = (await eda.dmt_Project.getCurrentProjectInfo())?.uuid;
	const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
	if (doc?.documentType === 1)
		return { project, source: doc.uuid, page: 'schematic' };
	if (!project || (doc?.documentType != null && doc.documentType !== 9))
		return { project, page: 'other' };
	const items = await eda.sch_PrimitiveComponent.getAll();
	const frame = items.find(i => i.getState_ComponentType() === 'sheet')?.getState_PrimitiveId();
	const props = items.map(p => p.getState_OtherProperty?.()).filter(Boolean);
	return { project, frame, page: props.some(p => p?.CosimDraft) ? 'draft' : props.some(p => p?.CosimPageV2) ? 'paired' : hasLabController(items) ? 'lab' : 'unpaired' };
}

export async function authorizedSource(q: Request) {
	const page = await readPage();
	if (!q.params.project || q.params.project !== page.parentProjectUuid || q.params.source !== page.uuid || q.method !== 'convert')
		throw new Error('当前工程或原图与请求不一致，请重新读取状态');
	return page;
}

export async function respond(q: Request, action: () => Promise<unknown>) {
	const send = (data: object) => eda.sys_MessageBus.publish('prelude-reply-v1', { id: q.id, ...data });
	try {
		send({ ok: true, data: await action() });
	}
	catch (e) {
		send({ ok: false, error: e instanceof Error ? e.message : String(e) });
	}
}

export function installRemote(run: (request: Request) => Promise<void>) {
	let pending = Promise.resolve();
	eda.sys_MessageBus.subscribe('prelude-request-v1', (q: Request) => {
		if (typeof q?.id !== 'string' || !q.id || q.id.length > 96 || typeof q.params !== 'object' || !q.params)
			return;
		const result = pending.then(() => run(q));
		pending = result.catch(() => {});
		return result;
	});
}
