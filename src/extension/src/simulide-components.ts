export function attr(tag: string, key: string) {
	const value = tag.match(new RegExp(`\\s${key}="([^"]+)"`))?.[1];
	if (!value)
		throw new Error(`求解网表缺少 ${key}`);
	return value;
}

// Local identifiers belong to one Wasm circuit. No diagram names, UIDs or
// editor coordinates are interpolated into the simulator XML.
export class SimulideComponents {
	items: string[] = [];
	connectors: string[] = [];
	private serial: number;

	constructor(serial = 0) {
		this.serial = serial;
	}

	add(type: string, props = '') {
		const id = `${type}-${++this.serial}`;
		this.items.push(`<item itemtype="${type}" CircId="${id}" mainComp="false" label="${id}" ${props}/>`);
		return id;
	}

	connect(a: string, b: string) {
		this.connectors.push(`<item itemtype="Connector" uid="Connector-${++this.serial}" startpinid="${a}" endpinid="${b}"/>`);
	}

	link(a: string, b: string) {
		const wire = this.add('Wire');
		this.connect(`${wire}-lPin`, a);
		this.connect(`${wire}-rPin`, b);
		return wire;
	}

	contact() {
		return this.add('Switch', 'Norm_Close="false" DT="false" Poles="1" Checked="false"');
	}

	resistor(ohms: number) {
		return this.add('Resistor', `Resistance="${ohms} Ω"`);
	}

	led() {
		return this.add('Led', 'Color="Green" Grounded="false" Threshold="2 V" MaxCurrent="20 mA" Resistance="10 Ω"');
	}

	probe(pin: string) {
		const id = this.add('Probe', `voltMes="${pin}"`);
		return `${id}-${pin}`;
	}

	// The source impedance belongs to the MCU, never to an external load.
	output() {
		const rail = this.add('Rail', 'Voltage="0 V"');
		const output = this.resistor(30);
		const gate = this.contact();
		this.link(`${rail}-outnod`, `${output}-lPin`);
		this.link(`${output}-rPin`, `${gate}-pinP0`);
		return { rail, gate, pin: `${gate}-switch0pinN` };
	}
}
