import type { ExampleId, Placement } from './example-placement.ts';
import { examplePlacement } from './example-placement.ts';
import { canonicalWire } from './instrument-wires.ts';
import { lab } from './instrument-library.ts';
import { readLabWires } from './lab-network.ts';
import { labC3, labMqtt, labSht } from './lab-parts.ts';
import { directContext, emptyDrawing, openLabPage } from './native.ts';
import { body, serialPins } from './registry.ts';
import { simulationFlags } from './simulation-symbol.ts';
import { copyValue } from './simulation-values.ts';

// A placement recipe only. No graph or solved values from this file are
// ever passed to the runtime. Students may change any wire after placement.
const elements: Placement[] = [
	['U1', labC3, 390, 430],
	['TH1', labSht, 800, 455],
	['R1', 'R', 550, 560, 270, '10000Ω'],
	['R2', 'R', 640, 560, 270, '10000Ω'],
	['R3', 'R', 590, 350, 0, '330Ω'],
	['LED1', 'LED', 715, 350],
	['V1', 'V', 250, 510, 0, '3.3V'],
	['V2', 'V', 250, 490, 0, '3.3V'],
	['V3', 'V', 560, 635, 180, '3.3V'],
	['V4', 'V', 650, 635, 180, '3.3V'],
	['V5', 'V', 950, 490, 180, '3.3V'],
	['GND1', 'G', 240, 350],
	['GND2', 'G', 285, 330],
	['GND3', 'G', 685, 430],
	['GND4', 'G', 935, 430],
	['GND5', 'G', 800, 350],
];

type Location = [number, number];
type Route = [string, string, string];
const routes: Route[] = [
	['3V3', 'V1.1', 'U1.1'],
	['3V3', 'V2.1', 'U1.2'],
	['GND', 'U1.9', 'GND1.1'],
	['GND', 'U1.19', 'GND2.1'],
	['3V3', 'V5.1', 'TH1.5'],
	['GND', 'TH1.2', 'GND3.1'],
	['GND', 'TH1.8', 'GND4.1'],
	['LED_OUT', 'U1.6', 'R3.1'],
	['LED_A', 'R3.2', 'LED1.1'],
	['GND', 'LED1.2', 'GND5.1'],
];

const serialElements: Placement[] = [
	['MQ1', labMqtt, 670, 225],
	['V6', 'V', 825, 230, 180, '3.3V'],
	['GND6', 'G', 815, 210],
];

export async function placeExample(project: string, frame: string, id: ExampleId) {
	return place(project, frame, false, await examplePlacement(id));
}

export async function placeThermal(project: string, frame: string, mqtt = false) {
	return place(project, frame, mqtt);
}

async function place(project: string, frame: string, mqtt: boolean, layout?: Awaited<ReturnType<typeof examplePlacement>>) {
	const api = eda.sch_PrimitiveComponent;
	const wire = eda.sch_PrimitiveWire;
	const system = await eda.lib_LibrariesList.getSystemLibraryUuid();
	const library = await lab.install();
	if (!library || !system)
		throw new Error('请先确认 Prelude 库和系统仿真库已加载');
	const context = await directContext();
	// Pro 4.1.128 can omit the active tab id with multiple SimulIDE tabs.
	// Placement never activates a tab. Tie it to the current project and
	// unique frame captured at click time, and recheck before every write.
	if (!project || !frame || context.project !== project || context.frame !== frame)
		throw new Error('当前工程或图页已切换，请在目标仿真页重新选择示例');
	if (context.items.length || (await api.getAll()).length !== 1 || !await emptyDrawing(frame) || (await readLabWires()).size)
		throw new Error('请新建一张空白仿真页，不覆盖已有内容');
	const ensure = async () => {
		const sheets = await api.getAllPrimitiveId('sheet' as ESCH_PrimitiveComponentType, false);
		if (sheets?.length !== 1 || sheets[0] !== frame || (await eda.dmt_Project.getCurrentProjectInfo())?.uuid !== project)
			throw new Error('放置期间已切页，请回到原测试页检查');
	};
	const created: string[] = [];
	const wires: string[] = [];
	const pins = new Map<string, Location>();
	function at(pin: string) {
		const point = pins.get(pin);
		if (!point)
			throw new Error(`未读到引脚 ${pin}`);
		return point;
	}
	try {
		for (const [ref, spec, x, y, rotation = 0, value] of layout?.parts ?? (mqtt ? [...elements, ...serialElements] : elements)) {
			const local = typeof spec !== 'string';
			await ensure();
			const placed = await api.create(local
				? { libraryUuid: library, uuid: spec.deviceId }
				: { libraryUuid: system, uuid: body(spec).uuid }, x, y, undefined, rotation, false, ...simulationFlags);
			if (!placed)
				throw new Error(`器件库放置失败 ${ref}`);
			const id = placed.getState_PrimitiveId();
			created.push(id);
			const props = { ...placed.getState_OtherProperty(), ...(local ? spec.attributes(system) : {}) };
			if (!local && value)
				props[body(spec).value!] = value;
			const otherProperty = copyValue(props, undefined, value ?? String(props['Sim Model Title'] ?? ''));
			await ensure();
			if (!await api.modify(id, { designator: ref, otherProperty }))
				throw new Error(`无法设置器件 ${ref}`);
			const pads = await api.getAllPinsByPrimitiveId(id) ?? [];
			const expected = layout?.expectedPins.get(ref);
			if (expected && (pads.length !== expected.length || expected.some(pin => !pads.some(p =>
				(spec === 'R' || String(p.getState_PinNumber()) === pin.number) && p.getState_X() === pin.x && p.getState_Y() === pin.y))))
				throw new Error(`${ref} 实际引脚位置与示例不符，已停止接线`);
			for (const p of pads)
				pins.set(`${ref}.${p.getState_PinNumber()}`, [p.getState_X(), p.getState_Y()]);
		}
		async function connect(net: string, segments: number[][]) {
			if (segments.some(([x, y, a, b]) => x !== a && y !== b))
				throw new Error(`${net} 引脚位置与器件库不符`);
			await ensure();
			const instance = await wire.create(segments, net || undefined);
			if (!instance)
				throw new Error(`${net} 接线失败`);
			wires.push(instance.getState_PrimitiveId());
		}
		if (layout) {
			for (const { net, line } of layout.routes)
				await connect(net, line);
		}
		else {
			for (const [net, a, b] of routes)
				await connect(net, [[...at(a), ...at(b)]]);
			for (const [net, driver, pad, resistor, supply] of [['SDA', 'U1.4', 'TH1.1', 'R1', 'V3.1'], ['SCL', 'U1.5', 'TH1.4', 'R2', 'V4.1']]) {
				// A rotated system resistor can number the bottom terminal 1.
				// Wiring through its opposite pad would short the bus to 3V3.
				const [top, bottom] = [at(`${resistor}.1`), at(`${resistor}.2`)].sort((a, b) => b[1] - a[1]);
				if (top[0] !== bottom[0] || top[1] <= bottom[1] || at(supply)[1] <= top[1] || bottom[1] <= at(driver)[1])
					throw new Error(`${resistor} 端点未处于电源与 ${net} 之间`);
				const joint = [bottom[0], at(driver)[1]];
				await connect('3V3', [[...at(supply), ...top]]);
				await connect(net, [[...at(driver), ...joint], [...joint, ...at(pad)], [...bottom, ...joint]]);
			}
			if (mqtt) {
				await connect('3V3', [[...at('MQ1.1'), ...at('V6.1')]]);
				await connect('GND', [[...at('MQ1.2'), ...at('GND6.1')]]);
				for (const [net, driver, pad, bend] of [['MCU_TX', 'U1.3', 'MQ1.3', 495], ['MCU_RX', 'U1.15', 'MQ1.4', 180]] as const) {
					const [x, y] = at(driver);
					const [endX, endY] = at(pad);
					await connect(net, [[x, y, bend, y], [bend, y, bend, endY], [bend, endY, endX, endY]]);
				}
			}
		}
		await ensure();
		const view = await openLabPage();
		const { board } = view;
		const expected = layout?.expected ?? (mqtt ? 7 : 6);
		if (mqtt) {
			const part = board.parts.find(p => p.ref === 'MQ1' && p.profile === labMqtt.model);
			const ports = part && serialPins(part);
			if (!ports || ports.rx !== board.gpio.get(4) || ports.tx !== board.gpio.get(3))
				throw new Error('串口回读与 IO4 → RX、IO3 ← TX 不一致');
		}
		// Native labels may merge many drawn wires into a single electrical net.
		const drawn = await readLabWires();
		const found = wires.filter(id => drawn.has(id)).length;
		const count = board.parts.length + view.instruments.length;
		if (count !== expected || found !== wires.length || drawn.size !== wires.length)
			throw new Error(`示例回读为 ${count}/${expected} 个器件和仪器、${found}/${wires.length} 条原始导线，请检查器件与接线`);
		if (layout) {
			for (const [i, route] of layout.routes.entries()) {
				const actual = drawn.get(wires[i])!;
				// The editor may assign its own name to an unlabeled wire.
				const net = route.net ? actual.getState_Net() : '';
				if (canonicalWire({ line: actual.getState_Line(), net }) !== canonicalWire(route))
					throw new Error(`示例导线 ${route.net || i + 1} 回读不一致`);
			}
			return view;
		}
		for (const [ref, gpio] of [['R1', 5], ['R2', 6]] as const) {
			const net = board.gpio.get(gpio);
			const pull = board.resistors.find(p => p.ref === ref);
			const sensor = board.sensors.find(p => p.ref === 'TH1');
			const dataPin = gpio === 5 ? 1 : 4;
			if (!net || net.startsWith('\0') || net === '3V3' || net === 'GND' || sensor?.nets[dataPin] !== net
				|| board.gpio.get(5) === board.gpio.get(6) || !pull?.nets.includes('3V3') || !pull.nets.includes(net))
				throw new Error(`${ref} 未正确上拉 GPIO${gpio}`);
		}
		return view;
	}
	catch (e) {
		// Only remove this attempt's ids, and only on the same original sheet.
		await ensure();
		if (wires.length && !await wire.delete(wires))
			throw new Error(`请检查未能撤回的接线 · ${String(e)}`);
		await ensure();
		if (created.length && !await api.delete(created))
			throw new Error(`请检查未能撤回的器件 · ${String(e)}`);
		throw e;
	}
}
