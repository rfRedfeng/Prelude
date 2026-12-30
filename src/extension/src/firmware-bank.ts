import type { Board, Part } from './board.ts';
import type { Image } from './firmware.ts';
import type { FlashRecord } from './flash-store.ts';

import type { Simulation } from './session.ts';
import { validateImages } from '../../core/runtime/boot.ts';
import { legacyEnvironment } from '../../kernel/sdk.ts';
import { targets } from './firmware.ts';
import { FlashStore, FlashUnavailable } from './flash-store.ts';

// Each page has a live bank, independent of the local Flash storage adapter.
// A designator is a user-facing selector. A bound image belongs to a UID.
export function selectProcessor(board: Board, selector: { uid?: string; ref?: string }) {
	const entries = board.controllers.filter(({ part }) =>
		(selector.uid === undefined || selector.uid === part.uid)
		&& (selector.ref === undefined || selector.ref === part.ref));
	if (entries.length !== 1)
		throw new Error('请选择唯一主控，多主控请双击对应芯片或指定实际位号');
	return entries[0].part;
}

export function completeImages(board: Board, images: ReadonlyMap<string, Image>) {
	return validateImages(board, legacyEnvironment, images);
}

export interface FlashScope { project: string; frame: string; source: string }
type Storage = Pick<FlashStore, 'read' | 'write'>;

export function localFlash() {
	const fs = eda.sys_FileSystem;
	return typeof fs?.getEdaPath === 'function' && typeof fs.readFileFromFileSystem === 'function' && typeof fs.saveFileToFileSystem === 'function' ? new FlashStore(fs) : undefined;
}

function sameFlash(original: Uint8Array, snapshot: Uint8Array) {
	if (original.length > snapshot.length)
		return false;
	for (let i = 0; i < snapshot.length; i++) {
		if (snapshot[i] !== (i < original.length ? original[i] : 0xFF))
			return false;
	}
	return true;
}

function hardware(part: Part) {
	return JSON.stringify([part.profile, part.props.Device, part.props.Symbol, Object.entries(part.physical ?? {}).sort()]);
}

export class FirmwareBank {
	private files = new Map<string, Image>();
	private layout = new Map<string, string>();
	private keys = new Map<string, string>();
	private seen = new Set<string>();
	readonly faults = new Set<string>();
	private store?: Storage;
	private warn: (message: string) => void;
	private unavailable = false;

	// The firmware remains usable in memory. One notice per session rather
	// than one for every processor, cache probe and write attempt.
	noteUnavailable() {
		if (!this.unavailable)
			this.warn('本机 Flash 暂不可用。可手动导入固件，仅本次会话有效。跨次保存请检查扩展管理器中的「允许外部交互」和存储目录。');
		this.unavailable = true;
	}

	constructor(store?: Storage, warn: (message: string) => void = () => {}) {
		this.store = store;
		this.warn = warn;
	}

	get images(): ReadonlyMap<string, Image> { return this.files; }

	prepare(board: Board, scope?: FlashScope) {
		const next = new Map<string, string>();
		const keys = new Map<string, string>();
		for (const { part } of board.controllers) {
			const signature = hardware(part);
			next.set(part.uid, signature);
			if (scope?.project && scope.frame && part.uid)
				keys.set(part.uid, JSON.stringify(['chip-v1', scope.project, scope.frame, scope.source, part.uid, targets.get(part.profile).id, signature]));
		}
		for (const [uid, old] of this.layout) {
			if (next.get(uid) !== old || keys.get(uid) !== this.keys.get(uid)) {
				this.files.delete(uid);
				this.seen.delete(uid);
				this.faults.delete(uid);
			}
		}
		this.keys = keys;
		this.layout = next;
	}

	async restore(board: Board, scope: FlashScope) {
		this.prepare(board, scope);
		if (!this.store)
			return;
		for (const { part } of board.controllers) {
			const { uid } = part;
			const key = this.keys.get(uid);
			if (!key || this.seen.has(uid) || this.files.has(uid))
				continue;
			this.seen.add(uid);
			try {
				const record = await this.store.read(key);
				if (!record || key !== this.keys.get(uid) || this.files.has(uid))
					continue;
				const image = targets.bind(part, record.name, record.bytes);
				this.bind(part, { ...image, summary: record.summary, example: record.example, flash: 'restored' });
			}
			catch (e) {
				if (e instanceof FlashUnavailable) {
					this.noteUnavailable();
					continue;
				}
				this.faults.add(uid);
				this.warn(`${part.ref} 本机 Flash 无效，未加载。请清除后重新导入完整固件`);
			}
		}
	}

	private check(part: Part, image?: Image) {
		if (this.layout.get(part.uid) !== hardware(part) || (image && !targets.matches(image, part)))
			throw new Error('固件与当前主控不匹配');
	}

	bind(part: Part, image?: Image) {
		this.check(part, image);
		if (image)
			this.files.set(part.uid, image);
		else this.files.delete(part.uid);
	}

	async program(part: Part, image?: Image) {
		this.check(part, image);
		const key = this.keys.get(part.uid);
		const current = this.files.get(part.uid);
		if (!key || !this.store || (!image && current?.flash === 'session')) {
			if (image)
				image.flash = 'session';
			this.bind(part, image);
			return;
		}
		try {
			const record: FlashRecord | undefined = image && {
				name: image.name,
				bytes: image.bytes,
				summary: image.summary,
				example: image.example,
			};
			await this.store.write(key, record);
		}
		catch (e) {
			if (!(e instanceof FlashUnavailable) || (current && current.flash !== 'session') || !image)
				throw new Error(`${part.ref} 未能${image ? '保存' : '清除'}本机 Flash，原绑定保留。请检查外部交互权限、存储空间和文件完整性`);
			this.noteUnavailable();
			image.flash = 'session';
			this.bind(part, image);
			return;
		}
		if (key !== this.keys.get(part.uid))
			throw new Error('保存期间主控已变化，请重新打开图页');
		this.unavailable = false;
		this.faults.delete(part.uid);
		if (image)
			image.flash = 'saved';
		this.bind(part, image);
	}

	// Capture before the clock releases secondary CPUs. Never store RAM,
	// program counters, UART traffic or another processor's state.
	async checkpoint(sim?: Simulation) {
		if (!sim?.processors)
			return;
		for (const { cpu, binding: { part } } of sim.processors) {
			const device = sim.board.controllers.find(c => c.part.uid === part.uid)?.part;
			const previous = this.files.get(part.uid);
			if (!device || !previous || !cpu.flashSnapshot)
				continue;
			try {
				const bytes = cpu.flashSnapshot();
				if (!bytes || sameFlash(previous.bytes, bytes))
					continue;
				targets.get(part.profile).inspect(bytes);
				await this.program(device, { ...previous, bytes });
			}
			catch {
				this.warn(`${part.ref} 运行期间的 Flash 更改未保存，保留上次有效镜像`);
			}
		}
	}

	reset() {
		this.layout.clear();
		this.keys.clear();
		this.seen.clear();
		this.faults.clear();
		this.files.clear();
	}
}
