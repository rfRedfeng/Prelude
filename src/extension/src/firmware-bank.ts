import { validateImages } from '../../core/runtime/boot.ts';
import { legacyEnvironment } from '../../kernel/sdk.ts';
import type { Board, Part } from './board.ts';
import type { Image } from './firmware.ts';
import { targets } from './firmware.ts';

// Persistent within one converted page, never serialized to the drawing.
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

export class FirmwareBank {
	private files = new Map<string, Image>();
	private layout = new Map<string, string>();

	get images(): ReadonlyMap<string, Image> { return this.files; }

	prepare(board: Board) {
		const next = new Map(board.controllers.map(({ part }) => [
			part.uid,
			JSON.stringify([part.profile, part.props.Device, part.props.Symbol, part.physical]),
		]));
		for (const uid of this.files.keys()) {
			if (!next.has(uid) || next.get(uid) !== this.layout.get(uid))
				this.files.delete(uid);
		}
		this.layout = next;
	}

	bind(part: Part, image?: Image) {
		if (!this.layout.has(part.uid) || (image && !targets.matches(image, part)))
			throw new Error('固件与当前主控不匹配');
		if (image)
			this.files.set(part.uid, image);
		else this.files.delete(part.uid);
	}

	reset() {
		this.layout.clear();
		this.files.clear();
	}
}
