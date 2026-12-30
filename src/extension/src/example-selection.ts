import type { BundledExample } from './firmware-examples.ts';
import { isBundledExample } from './firmware-examples.ts';
import { stem } from './flash-store.ts';

// Host-owned settings only remember a catalogue choice, never bytes, paths,
// telemetry or Flash snapshots. Match the complete chip identity on read.
function preference(key: string) {
	return 'prelude-example-v1-' + stem(key);
}

export function selectedExample(key: string): BundledExample | undefined {
	try {
		const item = eda.sys_Storage?.getExtensionUserConfig(preference(key));
		if (item?.key === key && isBundledExample(item.example)) return item.example;
	}
	catch { /* Extension preferences are optional. */ }
}

export async function rememberExample(key: string, example?: BundledExample) {
	try {
		const name = preference(key);
		const storage = eda.sys_Storage;
		const previous = storage?.getExtensionUserConfig(name);
		if (previous !== undefined && previous?.key !== key) return false;
		if (!example) {
			if (!previous) return true;
			return await storage.deleteExtensionUserConfig(name) && storage.getExtensionUserConfig(name) === undefined;
		}
		if (!isBundledExample(example)) return false;
		if (previous?.example === example) return true;
		return await storage.setExtensionUserConfig(name, { key, example }) && selectedExample(key) === example;
	}
	catch { return false; }
}
