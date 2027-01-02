import { canonicalNet } from '../../core/circuit/topology.ts';
import { powerSettings } from '../../core/devices/power.ts';
import type { BindingRow, RawPage } from './bindings.ts';
import { routes } from './instrument-wires.ts';
import { definition } from './registry.ts';

// Parse the entire label. VCC, BUS_5V and GPIO12 are not voltage specifications.
export function namedVoltage(name: string) {
	const match = /^\+?(\d+)(?:v(\d+)|(?:\.(\d+))?v)$/i.exec(name.trim());
	if (!match) return;
	const volts = Number(match[1] + '.' + (match[2] ?? match[3] ?? '0'));
	return volts >= 0.1 && volts <= 24 ? volts : undefined;
}

export function flagAnchors(wires: RawPage['wires']) {
	const names = new Map<string, Set<string>>();
	for (const wire of wires) for (const [x, y, a, b] of routes(wire)) {
		for (const key of [x + ',' + y, a + ',' + b]) {
			if (!names.has(key)) names.set(key, new Set());
			if (wire.net.trim()) names.get(key)!.add(canonicalNet(wire.net.trim()));
		}
	}
	return (x: number, y: number, name: string) => {
		const local = names.get(x + ',' + y);
		return { x, y, attached: !!local, name: canonicalNet(name.trim()) || (local?.size === 1 ? [...local][0] : '') };
	};
}

// Resolve after package mapping. An LDO OUT, an inlet (even switched off)
// or another declared supply owns the node before a name can suggest power.
export function configureFlags(raw: RawPage, rows: BindingRow[]) {
	const owners = new Map<string, string>();
	for (const row of rows) {
		const c = row.choice;
		if (!c || c.profile === 'ignore' || row.origin === 'unbound' || raw.components[row.uid]?.props?.PreludeNetFlag) continue;
		const spec = definition(c.profile);
		const role = ({ regulator: 'OUT', inlet: 'VBUS', rail: 'NET', net: 'NET' } as Record<string,string>)[spec.category];
		const logical = spec.pins.find(p => p.role === role);
		if (!logical) continue;
		const net = row.pins.find(p => p.number === c.pins[logical.number])?.net;
		if (net) owners.set(net, row.ref);
	}
	for (const row of rows) {
		const props = raw.components[row.uid]?.props;
		if (!props?.PreludeNetFlag || !row.pins.length) continue;
		const net = row.pins[0].net;
		const fixed = !!props.PreludeFixed;
		const owner = fixed ? '原图固定电源' : owners.get(net);
		const volts = namedVoltage(net);
		row.rail = { volts, owner, net, fixed };
		if (row.origin === 'unbound') continue;
		if (row.choice?.profile === 'ignore') {
			if (!fixed && net) {
				row.choice = !owner && volts !== undefined
					? { profile: 'prelude.rail', pins: { 1: '1' }, power: powerSettings('prelude.rail', { volts, enabled: true }) }
					: { profile: 'prelude.net', pins: { 1: '1' } };
			}
			row.origin = 'auto';
		}
		row.reason = !net ? '符号未命名且没有可确认的网络，请在原图设置网络名或接到已命名导线。'
			: owner ? owner + ' 已占用供电端。此符号只连接同名网络。'
				: row.choice?.profile === 'prelude.net' ? '仅连接同名网络，不产生电压。'
					: row.origin === 'auto' ? '根据完整网络名预填电压，可修改。' : '已采用本图设置，原图网名保持不变。';
	}
}
