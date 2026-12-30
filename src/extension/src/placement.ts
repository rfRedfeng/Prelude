import type { Source } from './draft.ts';

export interface DeviceRef { libraryUuid: string; uuid: string; subpart?: string; catalogue?: boolean }

// Pro 4.1 can report a project-local ID on a system-library instance.
// create() needs the catalogue ID; a subsequently read instance must still
// match its original project ID, symbol, subpart and pin coordinates.
export function placementResolver(raw: Source, library?: string) {
	const cache = new Map<string, DeviceRef>();
	return async (uid: string, ref: string, source: DeviceRef): Promise<DeviceRef> => {
		if (!/^[0-9a-f]{16}$/i.test(source.uuid))
			return source;
		library ??= await eda.lib_LibrariesList.getSystemLibraryUuid();
		if (source.libraryUuid !== library)
			return source;
		const props = raw.components[uid]?.props;
		const code = props?.['Supplier Part']?.trim();
		const mpn = props?.['Manufacturer Part']?.trim();
		if (!code || !/^C\d+$/.test(code) || !mpn)
			throw new Error(`${ref} 的系统库器件缺少立创料号或制造商型号，未写入`);
		const key = JSON.stringify([source.uuid, code, mpn]);
		let resolved = cache.get(key);
		if (!resolved) {
			let timer: ReturnType<typeof setTimeout> | undefined;
			try {
				const result = await Promise.race([
					eda.lib_Device.getByLcscIds(code, undefined, true),
					new Promise<never>((_, reject) => {
						timer = setTimeout(() => reject(new Error(`${ref} 查询系统库 ${code} 超时，未写入`)), 12000);
					}),
				]);
				const matches = result.filter(m => m.libraryUuid === library && /^[0-9a-f]{32}$/i.test(m.uuid)
					&& m.name === mpn && (!m.otherProperty?.['Supplier Part'] || m.otherProperty['Supplier Part'] === code));
				if (matches.length !== 1)
					throw new Error(`${ref} 无法唯一定位系统库器件 ${code} / ${mpn}，未写入`);
				resolved = { libraryUuid: matches[0].libraryUuid, uuid: matches[0].uuid, catalogue: true };
				cache.set(key, resolved);
			}
			finally {
				clearTimeout(timer);
			}
		}
		return { ...source, ...resolved };
	};
}

// The system catalogue create() API uses clockwise angles. Instance
// rotation on the ordinary schematic is read counterclockwise.
export function placementAngle(device: DeviceRef, rotation: number) {
	return device.catalogue ? (360 - rotation) % 360 : rotation;
}
