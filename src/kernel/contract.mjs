// Reusable checks for a polling fixture that is known to stay alive for 'ticks'.
// Supply real firmware from the target under test. This is not a hardware calibration.
import assert from 'node:assert/strict';
import { event } from './sdk.ts';

export async function checkProcessor({ boot, terminals, ticks = 128 }) {
	assert.ok(ticks > 0 && Number.isSafeInteger(ticks) && terminals.length);
	const a = await boot();
	try {
		const b = await boot();
		try {
			assert.notEqual(a, b);
			const rate = a.cycles_per_us();
			assert.ok(Number.isFinite(rate) && rate > 0);
			assert.equal(a.cycles(), 0);
			assert.equal(a.run(0), 0);
			const sample = () => {
				const levels = new Map();
				const volts = new Map();
				for (const io of terminals) {
					const pad = a.pad(io);
					for (const k of ['high', 'low', 'pullUp', 'pullDown']) assert.equal(typeof pad[k], 'boolean');
					assert.ok(!(pad.high && pad.low) && !(pad.pullUp && pad.pullDown));
					for (const r of [pad.outputOhms, pad.pullOhms])
						if (r !== undefined) assert.ok(Number.isFinite(r) && r > 0);
					levels.set(io, !!pad.high);
					volts.set(io, pad.high ? 3.3 : 0);
				}
				a.receive(levels, volts, 3.3);
				levels.clear();
				volts.clear();
			};
			sample();
			while (a.cycles() < ticks) {
				const before = a.cycles();
				const end = Math.min(ticks, before + 7, a.next ?? Infinity);
				const flags = a.run(end);
				assert.ok(Number.isSafeInteger(flags) && !(flags & event.stopped));
				assert.ok(Number.isSafeInteger(a.cycles()) && a.cycles() > before && a.cycles() <= end);
				a.update?.(a.cycles(), flags);
				sample();
				assert.equal(a.cycles_per_us(), rate);
				assert.equal(b.cycles(), 0);
				assert.equal(typeof a.uart(), 'string');
			}
		}
		finally { b.free(); }
	}
	finally { a.free(); }
}
