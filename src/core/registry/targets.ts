import type { AssetReader, Device, Image, ProcessorEngine, Target } from '../contracts/index.ts';

export class ProcessorEngines {
	private entries = new Map<string, ProcessorEngine>();

	check(engine: ProcessorEngine) {
		if (!engine.id || typeof engine.boot !== 'function' || typeof engine.supports !== 'function' || this.entries.has(engine.id))
			throw new Error(`无效或重复的主控引擎 ${engine.id}`);
	}

	register(engine: ProcessorEngine) {
		this.check(engine);
		this.entries.set(engine.id, engine);
	}

	get(id: string, target: string) {
		const engine = this.entries.get(id);
		if (!engine?.supports(target))
			throw new Error(`主控引擎 ${id} 未安装或不支持 ${target}`);
		return engine;
	}
}

export class Targets {
	private entries = new Map<string, Target>();
	private processors: ProcessorEngines;

	constructor(processors = new ProcessorEngines()) {
		this.processors = processors;
	}

	check(profile: string, target: Target) {
		const terminals = [...target.terminals.values()];
		if (!profile || !target.id || !target.extensions.length || !target.engine || typeof target.inspect !== 'function'
			|| !Number.isSafeInteger(target.limit) || target.limit <= 0 || this.entries.has(profile)
			|| (target.nominalMa !== undefined && (!Number.isFinite(target.nominalMa) || target.nominalMa <= 0))
			|| (target.sramBytes !== undefined && (!Number.isSafeInteger(target.sramBytes) || target.sramBytes <= 0))
			|| terminals.some(io => !Number.isSafeInteger(io) || io < 0) || new Set(terminals).size !== terminals.length)
			throw new Error(`无效或重复的固件目标 ${profile}`);
	}

	register(profile: string, target: Target) {
		this.check(profile, target);
		// Packages may be shared across environments. Keep mutable metadata local.
		this.entries.set(profile, {
			...target,
			terminals: new Map(target.terminals),
			extensions: [...target.extensions], power: [...target.power], ground: [...target.ground],
			optionalGround: target.optionalGround?.slice(), optional: target.optional?.slice(),
		});
	}

	get(profile: string) {
		const target = this.entries.get(profile);
		if (!target)
			throw new Error(`未安装该主控的仿真内核 ${profile}`);
		return target;
	}

	private inspect(target: Target, bytes: Uint8Array) {
		if (!(bytes instanceof Uint8Array) || !bytes.byteLength) throw new Error('未提供有效的固件字节');
		if (bytes.length > target.limit) throw new Error(`固件过大 · ${target.hint}`);
		target.inspect(bytes);
	}

	fileLimit(device: Device, name: string) {
		const target = this.get(device.profile);
		if (!/\.hex$/i.test(name)) return target.limit;
		if (!target.decodeHex) throw new Error('该主控不支持 Intel HEX，请选择 ' + target.extensions.join(' / '));
		// A one-byte data record with CRLF takes 15 bytes of text.
		return Math.min(32 * 1024 * 1024, 16 * target.limit + 4096);
	}

	bind(device: Device, name: string, bytes: Uint8Array): Image {
		if (/\.hex$/i.test(name)) {
			const target = this.get(device.profile);
			if (bytes.length > this.fileLimit(device, name)) throw new Error('Intel HEX 文件过大，请检查目标容量或使用 BIN');
			bytes = target.decodeHex!(bytes, target.limit);
		}
		return this.bindImage(device, name, bytes);
	}

	// Flash snapshots already contain decoded bytes. Keep the original filename
	// for display without interpreting the persisted data as text a second time.
	bindImage(device: Device, name: string, bytes: Uint8Array): Image {
		if (!device.uid) throw new Error('缺少主控 UID');
		const target = this.get(device.profile);
		this.inspect(target, bytes);
		return { name, bytes, uid: device.uid, profile: device.profile, target: target.id };
	}

	matches(image: Image | undefined, device: Device) {
		return !!image && !!device.uid && image.uid === device.uid
			&& image.profile === device.profile && image.target === this.get(device.profile).id;
	}

	async start(device: Device, image: Image, asset: AssetReader, engineId?: string) {
		if (!this.matches(image, device))
			throw new Error('固件与当前主控不匹配，请重新导入');
		const target = this.get(device.profile);
		this.inspect(target, image.bytes);
		const engine = this.processors.get(engineId ?? target.engine, target.id);
		return engine.boot(target.id, image.bytes, asset);
	}
}
