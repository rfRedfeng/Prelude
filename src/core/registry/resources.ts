import type { AssetDescriptor, AssetReader } from '../contracts/index.ts';

// Keys identify host-approved byte sources. The kernel never resolves filesystem paths.
export function isAssetId(id: string) {
	return typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id);
}

export function createAssetReader(entries: readonly AssetDescriptor[], read: AssetReader): AssetReader {
	const allowed = new Map<string, string>();
	for (const { id, sha256 } of entries) {
		if (!isAssetId(id) || allowed.has(id) || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256))
			throw Error('无效或重复的资源声明 ' + id);
		allowed.set(id, sha256.toLowerCase());
	}
	return async id => {
		const expected = allowed.get(id);
		if (!expected) throw Error('未声明的资源 ' + id);
		const source = await read(id);
		if (!(source instanceof Uint8Array) || !source.byteLength) throw Error('资源缺失或为空 ' + id);
		const bytes = Uint8Array.from(source);
		const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
		const actual = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
		if (actual !== expected) throw Error('资源 SHA-256 不匹配 ' + id);
		return bytes;
	};
}
