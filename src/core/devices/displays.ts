import type { DeviceDriver } from '../api/index.ts';
import type { RuntimeCircuit, RuntimePart } from '../circuit/types.ts';
import type { Definition, DisplayFrame } from '../contracts/index.ts';
import type { ModelEnvironment } from '../registry/index.ts';
import type { Peripherals } from '../runtime/peripherals.ts';
import { resolveTopology } from '../circuit/topology.ts';
import { i2cWiring, terminal } from './wiring.ts';
import { createI2cSink } from './i2c-sink.ts';
import { sensorSupply } from './sensor-power.ts';
import { Ssd1306 } from './ssd1306.ts';
import { Lcd1602 } from './lcd1602.ts';

// Module pins are logical roles. Physical connector order belongs to the drawing.
function moduleProfile(id: string, mpn: string, address: number): Definition {
	return {
		id, version: 1, category: 'display', driver: 'display.' + id,
		match: { manufacturer: 'EDA-Cosim', mpn, footprint: 'virtual' },
		bus: { kind: 'i2c', address }, inputs: [],
		pins: ['GND', 'VCC', 'SCL', 'SDA'].map((role, i) => ({ role, label: role, number: String(i + 1) })),
	};
}
export const oled = moduleProfile('oled.ssd1306-i2c', 'SSD1306 OLED 128×64 · 0x3C', 0x3C);
export const lcd = moduleProfile('lcd.hd44780-pcf8574', 'LCD1602 HD44780 + PCF8574 · 0x27', 0x27);

interface DisplayController {
	readonly supplyUa: number;
	kind: DisplayFrame['kind'];
	begin(): void;
	write(byte: number): void;
	snapshot(): Pick<DisplayFrame, 'width' | 'height' | 'on' | 'pixels' | 'lines' | 'backlight' | 'warnings'>;
}

export function displayWiring(board: RuntimeCircuit, root: (net: string) => string, high: string, low: string, definition: ModelEnvironment['definition']) {
	const parts = board.parts.filter(p => p.model === 'display');
	if (parts.length && !board.pinSimulation)
		throw new Error('显示屏需要逐位电气内核');
	return i2cWiring(board, parts, root, high, low, definition, (part, port) => {
		if (port('VCC') !== high || port('GND') !== low)
			throw new Error(part.ref + ' 请核对显示屏 VCC 和 GND');
		return definition(part.profile).bus.address!;
	});
}

export function mountDisplay(bus: Peripherals, part: RuntimePart, models: ModelEnvironment) {
	const { ref, uid, profile } = part;
	const def = models.definition(profile);
	const create = models.registry.get('driver', def.driver) as () => DisplayController;
	const target = create();
	const address = def.bus.address!;
	const sda = terminal(part, 'SDA', models.definition);
	const scl = terminal(part, 'SCL', models.definition);
	const sink = createI2cSink({ ref, sda, scl, address, target });
	bus.install(uid, { ...sink, supply: sensorSupply(part, models.definition, target, 'VCC'),
		powerLost() { sink.powerLost(); Object.assign(target, create()); } });
	const observe = () => ({ address, sda, scl, writes: sink.writes, transactions: sink.transactions });
	const display = (): DisplayFrame => ({ ref, uid, profile, kind: target.kind, ...observe(), ...target.snapshot() });
	return { observe, display };
}

export function installDisplays(models: ModelEnvironment, drivers?: Map<string, DeviceDriver>) {
	models.registry.registerCategory('display', { ports: ['VCC', 'GND'], view: 'original' });
	const checked = new WeakSet<RuntimeCircuit>();
	const driver: DeviceDriver = {
		validate({ board }) {
			if (checked.has(board)) return;
			const { supplyRoot: root, high, low } = resolveTopology(board, new Set(), models.targets);
			board.warnings.push(...displayWiring(board, root, high, low, models.definition).warnings);
			checked.add(board);
		},
		install: ({ bus, part }) => mountDisplay(bus, part, models),
	};
	function add(profile: Definition, create: () => DisplayController) {
		if (drivers?.has(profile.id)) throw Error('重复的器件驱动 ' + profile.id);
		models.registry.registerDriver(profile.driver, create);
		models.registerDevice(profile);
		drivers?.set(profile.id, driver);
	}
	add(oled, () => new Ssd1306());
	add(lcd, () => new Lcd1602());
}
