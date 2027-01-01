import type { SheetOp } from './lab-experiment.ts';
import type { SramRequest } from './readings.ts';
import type { Choices } from './bindings.ts';
import type { Image } from './firmware.ts';
import { targets } from './firmware.ts';

export const PROTOCOL_VERSION = 2;
export const REQUEST_TOPIC_V2 = 'prelude-request-v2';
export const REPLY_TOPIC_V2 = 'prelude-reply-v2';
export const REQUEST_TOPIC_V1 = 'prelude-request-v1';
export const REPLY_TOPIC_V1 = 'prelude-reply-v1';

export type Origin = 'mcp' | 'cli' | 'panel' | 'menu' | 'eda';
export type RunState = 'idle' | 'starting' | 'running' | 'paused' | 'stopping';
export type ActionStatus = 'pending' | 'completed' | 'rejected' | 'timed_out';

export interface ActionReceipt {
	actionId: string;
	origin?: Origin;
	method: string;
	status: ActionStatus;
	runId?: string;
	state: RunState;
	sampleSeq: number;
	hostState: string;
	solverState: string;
	code?: string;
	message?: string;
	at: string;
}

export interface Request {
	protocolVersion?: number;
	id: string;
	actionId?: string;
	origin?: Origin;
	method:
		| 'status' | 'place_thermal' | 'bindings' | 'apply'
		| 'preflight' | 'firmware' | 'start' | 'pause' | 'resume' | 'advance'
		| 'page_debug' | 'input' | 'result' | 'stop' | 'cancel_upload' | 'close_page'
		| 'analysis' | 'open' | 'capture' | 'samples' | 'sheet_preview' | 'sheet_apply';
	params: {
		analysis?: Record<string,unknown>;
		frame?: string;
		project?: string;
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
		runId?: string;
		actionId?: string;
		paused?: boolean;
		sheetVersion?: string;
		ops?: SheetOp[];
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

// The selected document already carries its owning project. A separate
// project lookup can hang in semi-offline projects or race a tab switch.
export function isSchematic(doc?: IDMT_EditorDocumentItem): doc is IDMT_EditorDocumentItem & { parentProjectUuid: string } {
	return doc?.documentType === 1 && [doc.parentProjectUuid, doc.uuid, doc.tabId]
		.every(id => typeof id === 'string' && id.trim().length > 0);
}

export async function status() {
	const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
	const project = doc?.parentProjectUuid;
	if (isSchematic(doc))
		return { project, source: doc.uuid, frame: doc.uuid, page: 'schematic' };
	return { project, page: 'other' };
}

export async function respond(
	q: Request,
	action: () => Promise<unknown>,
	replyTopic = REPLY_TOPIC_V2,
	getReceipt?: () => ActionReceipt | undefined,
) {
	const actionId = q.actionId ?? q.params?.actionId ?? q.id;
	const send = (data: object) => {
		const receipt = getReceipt?.();
		return eda.sys_MessageBus.publish(replyTopic, {
			protocolVersion: PROTOCOL_VERSION,
			id: q.id,
			actionId,
			...(receipt ? { receipt } : {}),
			...data,
		});
	};
	try {
		const data = await action();
		send({ ok: true, data });
	}
	catch (e) {
		const code = (e as { code?: string })?.code;
		send({
			ok: false,
			...(typeof code === 'string' ? { code } : {}),
			error: e instanceof Error ? e.message : String(e),
		});
	}
}

export function installRemote(
	run: (request: Request) => Promise<void>,
	readLegacyStatus?: () => Promise<Record<string, unknown>>,
	interrupt?: (request: Request) => void,
) {
	let pending = Promise.resolve();
	eda.sys_MessageBus.subscribe(REQUEST_TOPIC_V2, (q: Request) => {
		if (typeof q?.id !== 'string' || !q.id || q.id.length > 96 || typeof q.params !== 'object' || !q.params)
			return;
		const normalized: Request = {
			...q,
			protocolVersion: q.protocolVersion ?? PROTOCOL_VERSION,
			actionId: q.actionId ?? q.params.actionId ?? q.id,
		};
		// The host may await message-bus subscribers. Signal a running sweep now,
		// while keeping the actual operation and its receipt in the serial queue.
		if (normalized.protocolVersion === PROTOCOL_VERSION && (normalized.method === 'stop'
			|| (normalized.method === 'analysis' && normalized.params.analysis?.op === 'disable')))
			interrupt?.(normalized);
		const result = pending.then(() => run(normalized));
		pending = result.catch(() => {});
		return result;
	});
	// Isolate legacy v1 bus: allow read-only status probe, reject all writes and controls.
	eda.sys_MessageBus.subscribe(REQUEST_TOPIC_V1, (q: Request) => {
		if (typeof q?.id !== 'string' || !q.id || q.id.length > 96 || typeof q.params !== 'object' || !q.params)
			return;
		if (q.method !== 'status') {
			return eda.sys_MessageBus.publish(REPLY_TOPIC_V1, {
				id: q.id,
				ok: false,
				protocolVersion: PROTOCOL_VERSION,
				code: 'protocol_mismatch',
				error: '旧版协议 (v1) 禁止写入或控制，请更新至协议 v2',
			});
		}
		const result = pending.then(async () => {
			try {
				const base = readLegacyStatus ? await readLegacyStatus() : await status();
				eda.sys_MessageBus.publish(REPLY_TOPIC_V1, {
					id: q.id,
					ok: true,
					protocolVersion: PROTOCOL_VERSION,
					data: {
						...base,
						protocolVersion: PROTOCOL_VERSION,
						legacy: true,
						writeBlocked: true,
						message: '旧版协议 (v1) 仅支持只读状态，请升级至协议 v2',
					},
				});
			}
			catch (e) {
				eda.sys_MessageBus.publish(REPLY_TOPIC_V1, {
					id: q.id,
					ok: false,
					protocolVersion: PROTOCOL_VERSION,
					error: e instanceof Error ? e.message : String(e),
				});
			}
		});
		pending = result.catch(() => {});
		return result;
	});
}
