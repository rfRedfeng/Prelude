import type { PinModule } from './pin-module.ts';
import { modulePins } from './pin-module.ts';
import { spiLines, spiTarget } from './spi-target.ts';

const id = 'winbond.w25q32jv.spi.v1';
const capacity = 4 * 1024 * 1024;
const sectorSize = 4096;
const pageSize = 256;

export const w25q32: PinModule = {
	definition: {
		id, version: 1, driver: id, category: 'storage',
		match: { manufacturer: 'Winbond', mpn: 'W25Q32JV', footprint: 'virtual' },
		pins: modulePins(['VDD', 'GND', ...spiLines, 'WP', 'HOLD']),
		bus: { kind: 'spi', mode: 0, order: 'msb' }, inputs: [],
	},
	lines: spiLines, protocol: 'SPI', high: ['WP', 'HOLD'],
	create(port, mhz) {
		// Erased sectors consume no backing memory. Each instance owns its array.
		const sectors = new Map<number, Uint8Array>();
		let command = -1, bytes = 0, address = 0, reads = 0, programs = 0, erases = 0;
		let selected = false, busyUa = 0;
		let wel = false, blocked = false, due = Infinity, operation: (() => void) | undefined;
		let lastProgramAddress: number | undefined, lastEraseAddress: number | undefined;
		let erasedProgram: Uint8Array | undefined;
		const page = new Map<number, number>();
		const jedec = [0xef, 0x40, 0x16];
		const readByte = (a: number) => sectors.get(a >> 12)?.[a & (sectorSize - 1)] ?? 255;

		function currentPage(start: number) {
			const offset = start & (sectorSize - 1);
			return sectors.get(start >> 12)?.subarray(offset, offset + pageSize);
		}

		function complete(now: number) {
			if (now < due) return;
			operation?.();
			due = Infinity;
			operation = undefined;
			wel = false;
		}

		function schedule(now: number, us: number, apply: () => void) {
			due = now + Math.round(us * mhz);
			operation = apply;
			busyUa = command === 0x20 ? 25000 : 15000;
		}

		const channel = spiTarget(port, {
			select(now) {
				selected = true;
				complete(now);
				command = -1;
				blocked = false;
				bytes = address = 0;
				page.clear();
			},
			exchange(byte, now) {
				complete(now);
				if (command === -1) {
					command = byte;
					blocked = due !== Infinity && command !== 0x05;
				}
				bytes++;
				if (blocked) return;
				if (command === 0x05) return Number(due !== Infinity) | (Number(wel) << 1);
				if (due !== Infinity) return;
				if (command === 0x9f) return jedec[bytes - 1] ?? 255;
				if (![0x02, 0x03, 0x0b, 0x20].includes(command)) return;
				if (bytes >= 2 && bytes <= 4) address = ((address << 8) | byte) & (capacity - 1);
				if (command === 0x03 || command === 0x0b) {
					const header = command === 0x0b ? 5 : 4;
					if (bytes > header) reads++;
					if (bytes >= header) return readByte((address + bytes - header) & (capacity - 1));
				}
				if (command === 0x02 && bytes > 4) page.set((address + bytes - 5) & (pageSize - 1), byte);
			},
			deselect(now, aligned) {
				selected = false;
				complete(now);
				if (!aligned || blocked || due !== Infinity) return;
				if (command === 0x06 && bytes === 1) wel = true;
				if (command === 0x04 && bytes === 1) wel = false;
				if (!wel) return;
				if (command === 0x02 && bytes > 4) {
					const data = [...page];
					const block = address >> 12, offset = address & (sectorSize - pageSize);
					schedule(now, 700, () => {
						let sector = sectors.get(block);
						if (!sector) sectors.set(block, sector = new Uint8Array(sectorSize).fill(255));
						for (const [index, byte] of data) sector[offset + index] &= byte;
						lastProgramAddress = block * sectorSize + offset;
						erasedProgram = undefined;
						programs++;
					});
				}
				if (command === 0x20 && bytes === 4) {
					const block = address >> 12;
					schedule(now, 45000, () => {
						// The latest programmed page remains live until its sector
						// is erased. Preserve only that page, once, before deleting it.
						if (!erasedProgram && lastProgramAddress !== undefined && (lastProgramAddress >> 12) === block)
							erasedProgram = currentPage(lastProgramAddress)?.slice();
						lastEraseAddress = block * sectorSize;
						sectors.delete(block);
						erases++;
					});
				}
			},
		});
		return {
			channel,
			get reads() { return reads; },
			get next() { return due; },
			get supplyUa() { return due !== Infinity ? busyUa : selected ? 4000 : 10; },
			inspectPage(start, lastProgram = false) {
				if (!Number.isSafeInteger(start) || start < 0 || start > capacity - pageSize || start % pageSize !== 0)
					return;
				const selected = lastProgram ? lastProgramAddress : start;
				if (selected === undefined) return;
				const data = (lastProgram ? erasedProgram : undefined) ?? currentPage(selected);
				return {
					address: selected,
					bytes: data ? Array.from(data) : Array<number>(pageSize).fill(255),
					...(lastProgramAddress === undefined ? {} : { lastProgramAddress }),
					...(lastEraseAddress === undefined ? {} : { lastEraseAddress }),
				};
			},
			snapshot: () => ({ capacity, programs, erases, busy: due !== Infinity, writeEnabled: wel }),
			observe(now) { complete(now); return false; },
		};
	},
};
