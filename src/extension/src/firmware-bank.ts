import type { Board, Part } from './board.ts';
import type { Image } from './firmware.ts';
import type { FlashRecord } from './flash-store.ts';

import type { Simulation } from './session.ts';
import { validateImages } from '../../core/runtime/boot.ts';
import { legacyEnvironment } from '../../kernel/sdk.ts';
import { targets } from './firmware.ts';
import { FlashStore, FlashUnavailable } from './flash-store.ts';
import { bundledActions } from './firmware-examples.ts';
import { imageFor } from './firmware-files.ts';
import { rememberExample, selectedExample } from './example-selection.ts';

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
	private inactive = new Map<string, Image>();
	private layout = new Map<string, string>();
	private keys = new Map<string, string>();
	private seen = new Set<string>();
	readonly faults = new Set<string>();
	private store?: Storage;
	private readonly tabImages?: Map<string, Image>;
	private warn: (message: string) => void;
	private unavailable = false;

	// The firmware remains usable in memory. One notice per session rather
	// than one for every processor, cache probe and write attempt.
	noteUnavailable() {
		if (!this.unavailable)
			this.warn('自选固件仅本次会话有效。若需跨次保存，请检查扩展的「允许外部交互」和存储目录。');
		this.unavailable = true;
	}

	constructor(store?: Storage, warn: (message: string) => void = () => {},
		tabImages?: Map<string, Image>) {
		this.tabImages = tabImages;
		this.store = store;
		this.warn = warn;
	}

	get images(): ReadonlyMap<string, Image> { return this.files; }

	// Only images with the same project, page, UID and hardware can match
	// the freshly parsed drawing. Include loaded images even if disk access changed.
	imagesForCheck() {
		const records = new Map(this.tabImages);
		for (const [uid, image] of [...this.files, ...this.inactive]) {
			const key = this.keys.get(uid);
			if (key) records.set(key, image);
		}
		return records;
	}

	prepare(board: Board, scope?: FlashScope) {
		const next = new Map<string, string>();
		const keys = new Map<string, string>();
		for (const part of [...board.controllers.map(c => c.part), ...(board.suspended ?? [])]) {
			const signature = hardware(part);
			next.set(part.uid, signature);
			if (scope?.project && scope.frame && part.uid)
				keys.set(part.uid, JSON.stringify(['chip-v1', scope.project, scope.frame, scope.source, part.uid, targets.get(part.profile).id, signature]));
		}
		// The editor can re-create a controller when returning to an open tab.
		// A reused UID or designator alone must never revive an old image.
		if (this.tabImages?.size) {
			const active = new Set(keys.values());
			for (const key of this.tabImages.keys())
				if (!active.has(key)) this.tabImages.delete(key);
		}
		for (const [uid, old] of this.layout) {
			if (next.get(uid) !== old || keys.get(uid) !== this.keys.get(uid)) {
				this.files.delete(uid);
				this.inactive.delete(uid);
				this.seen.delete(uid);
				this.faults.delete(uid);
			}
		}
		for (const part of board.suspended ?? []) {
			const image = this.files.get(part.uid);
			if (image) this.inactive.set(part.uid, image);
			this.files.delete(part.uid);
		}
		for (const { part } of board.controllers) {
			const image = this.inactive.get(part.uid);
			if (image) this.files.set(part.uid, image);
			this.inactive.delete(part.uid);
		}
		this.keys = keys;
		this.layout = next;
	}

	async restore(board: Board, scope: FlashScope) {
		this.prepare(board, scope);
		const keys = this.keys;
		for (const { part } of board.controllers) {
			const { uid } = part;
			const key = keys.get(uid);
			if (key !== this.keys.get(uid))
				return;
			if (!key || this.seen.has(uid) || this.files.has(uid))
				continue;
			this.seen.add(uid);
			const temporary = this.tabImages?.get(key);
			if (temporary && targets.matches(temporary, part)) {
				this.bind(part, temporary);
				continue;
			}
			try {
				// Do not warn when merely opening a drawing in the default
				// sandbox. A custom image is optional, not a prerequisite.
				let record: FlashRecord | undefined;
				try {
					record = await this.store?.read(key);
				}
				catch (error) {
					if (!(error instanceof FlashUnavailable)) throw error;
				}
				if (key !== this.keys.get(uid) || this.files.has(uid)) continue;
				if (!record) {
					const example = selectedExample(key);
					if (example) {
						try {
							const image = await imageFor(bundledActions[example], part);
							if (image && key === this.keys.get(uid) && !this.files.has(uid))
								this.bind(part, { ...image, flash: 'exampleRestored' });
						}
						catch {
							if (key === this.keys.get(uid) && !this.files.has(uid))
								this.warn(`${part.ref} 内置固件读取失败，请运行环境自检或手动导入固件`);
						}
					}
					continue;
				}
				const image = targets.bindImage(part, record.name, record.bytes);
				this.bind(part, { ...image, summary: record.summary, example: record.example, flash: 'restored' });
			}
			catch (e) {
				if (key !== this.keys.get(uid) || this.files.has(uid))
					continue;
				if (e instanceof FlashUnavailable) continue;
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
		const key = this.keys.get(part.uid);
		if (key && this.tabImages) {
			if (image?.flash === 'session') this.tabImages.set(key, image);
			else this.tabImages.delete(key);
		}
	}

	async program(part: Part, image?: Image) {
		this.check(part, image);
		const key = this.keys.get(part.uid);
		const current = this.files.get(part.uid);
		if (!key || (!image && current?.flash === 'session')) {
			if (image)
				image.flash = 'session';
			this.bind(part, image);
			return;
		}
		const remembered = current?.flash === 'exampleSaved' || current?.flash === 'exampleRestored';
		if (remembered && !image) {
			if (!await rememberExample(key) || key !== this.keys.get(part.uid))
				throw new Error('未能清除内置示例选择，请检查扩展配置');
			this.bind(part);
			return;
		}
		try {
			if (!this.store) throw new FlashUnavailable();
			const record: FlashRecord | undefined = image && {
				name: image.name,
				bytes: image.bytes,
				summary: image.summary,
				example: image.example,
			};
			await this.store.write(key, record);
		}
		catch (e) {
			// A delayed permission failure belongs to the previous project. In
			// particular it must not fall back to a session binding on a new page.
			if (key !== this.keys.get(part.uid))
				throw new Error('保存期间主控已变化，请重新打开图页');
			if (!(e instanceof FlashUnavailable) || (current && current.flash !== 'session' && !remembered) || !image)
				throw new Error(`${part.ref} 未能${image ? '保存' : '清除'}本机 Flash，原绑定保留。请检查外部交互权限、存储空间和文件完整性`);
			if (image.example) {
				const ok = await rememberExample(key, image.example);
				if (!ok && remembered) throw new Error('更新示例选择失败，保留原绑定');
				image.flash = ok ? 'exampleSaved' : 'session';
			}
			else {
				if (remembered && !await rememberExample(key)) throw new Error('无法清除上次的示例选择，保留原绑定');
				this.noteUnavailable();
				image.flash = 'session';
			}
			if (key !== this.keys.get(part.uid)) throw new Error('保存期间主控已变化，请重新打开图页');
			this.bind(part, image);
			return;
		}
		if (key !== this.keys.get(part.uid))
			throw new Error('保存期间主控已变化，请重新打开图页');
		if (selectedExample(key) && !await rememberExample(key))
			this.warn('本机 Flash 已更新，旧示例选择未清除，请核对重开后的固件');
		if (key !== this.keys.get(part.uid)) throw new Error('保存期间主控已变化，请重新打开图页');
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

	reset(keepTab = false) {
		if (!keepTab) this.tabImages?.clear();
		this.layout.clear();
		this.keys.clear();
		this.seen.clear();
		this.faults.clear();
		this.files.clear();
		this.inactive.clear();
	}
}
