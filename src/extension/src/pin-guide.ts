import type { Definition } from './registry.ts';
import { targets } from './firmware.ts';
import { logic, scope } from './instrument-library.ts';
import { labKey, labParts } from './lab-parts.ts';
import { definition } from './registry.ts';

// This inspector reads one symbol. It must not open a lab session, check
// the rest of a drawing, allocate a firmware panel, or change a wire.
const frameId = 'preludePinGuide';
const request = 'prelude-pin-guide-request-v1';
const state = 'prelude-pin-guide-state-v1';

type Advice = [purpose: string, connection: string];
const pinRoles = new Map<string, Advice>([
	['VDD', ['供电', '接仿真电源 3V3。']],
	['VCC', ['供电', '接仿真电源 3V3。']],
	['GND', ['参考地', '与主控及其他器件共地。']],
	['EPAD', ['裸露焊盘', '模型允许悬空或接地。']],
	['SCL', ['I²C 时钟', '接主控配置的 SCL，同总线时钟线共用一只电阻上拉至 3V3。']],
	['SDA', ['I²C 数据', '接主控配置的 SDA，数据线单独用电阻上拉至 3V3。']],
	['SDO', ['地址选择', '接地选择 0x76，接 3V3 选择 0x77。']],
	['CSB', ['接口选择', '当前模型使用 I²C，接 3V3。']],
	['ALERT', ['告警输出', '本模型未模拟告警输出，请留空。']],
	['NRESET', ['复位', '本模型未模拟外部复位，请留空。']],
	['R', ['保留', '本模型要求留空。']],
	['DATA', ['双向单线', '接可切换输入和输出的主控端口，用电阻上拉至 3V3。']],
	['SCK', ['SPI 时钟', '接主控时钟输出，可与同一总线的其他器件共用。']],
	['MOSI', ['从机输入', '接主控 MOSI 输出。']],
	['MISO', ['从机输出', '接主控 MISO 输入。']],
	['CS', ['片选', '接独立的主控输出，低电平选中。可用电阻上拉，确保空闲时未选中。']],
	['WP', ['写保护', '接 3V3，保持写保护无效。']],
	['HOLD', ['暂停控制', '接 3V3，保持通信。']],
	['RX', ['串口接收', '接主控 TX。双方的波特率和帧格式需要一致。']],
	['TX', ['串口发送', '接主控 RX。单向上报时可通过电阻上拉至 3V3。']],
	['OUT', ['信号输出', '接被测输入端，避免与另一个输出端直接相连。']],
]);

function advise(def: Definition, role: string, number: number): Advice {
	if (def.category === 'mcu') {
		const target = targets.get(def.id);
		if (target.power.includes(number)) {
			const what = role === 'NRST' ? '复位' : role === 'EN' ? '使能' : '供电与偏置';
			return [what, '本仿真目标要求直连 3V3。'];
		}
		if (target.ground.includes(number))
			return [role === 'BOOT0' ? '启动选择' : '接地与偏置', '本仿真目标要求直连 GND。'];
		if (target.optionalGround?.includes(number))
			return ['可选地', '可留空，接线时须接 GND。'];
		if (target.id === 'esp32' && /^IO3[4-9]$/.test(role))
			return ['GPIO 输入', '仅输入，需要上拉或下拉时请外接电阻。'];
		if (target.terminals.has(role))
			return ['GPIO', '按固件配置选择输入、输出或已支持的外设功能，接对应信号。'];
		return ['未建模', '该端子无外部信号模型，仿真时请留空。'];
	}
	if (role === 'ADDR' && def.bus.address === 0x44)
		return ['地址选择', '接地选择 0x44，接 3V3 选择 0x45。'];
	if (role === 'ADDR' && def.bus.address === 0x23)
		return ['地址选择', '接地选择 0x23，接 3V3 选择 0x5C。'];
	return pinRoles.get(role) ?? ['信号', '请对照本器件的引脚定义确认接法。'];
}

function overview(def: Definition) {
	const { bus } = def;
	switch (bus.kind) {
		case 'i2c': {
			const choice = def.pins.some(p => ['ADDR', 'SDO'].includes(p.role));
			const address = choice ? '用地址选择端确定从机地址' : `从机地址 0x${bus.address!.toString(16).toUpperCase()}`;
			return `I²C · ${address}。同一总线的器件应使用不同地址，SDA 与 SCL 分开接线。`;
		}
		case 'spi': return `SPI 模式 ${bus.mode} · 高位先行。可共用时钟与数据线，片选信号需分开。`;
		case 'uart': return `UART · 默认 ${bus.baud} / ${bus.format}。收发交叉接线，两侧共地。`;
		case 'single-wire': return '单线通信 · 主控先发起请求，再切换为输入读取传感器应答。';
		default: return def.category === 'mcu'
			? `${targets.get(def.id).architecture} · 接好全部供电、使能和接地端。信号用途由固件及已支持的外设决定。`
			: '信号源 · 输出与参考地需接入同一被测电路。';
	}
}

function identify(item: ISCH_PrimitiveComponent) {
	const props = item.getState_OtherProperty() ?? {};
	const uuid = item.getState_Component?.()?.uuid;
	const meter = [logic, scope].find(m => m.model === props['Cosim Instrument'] || m.deviceId === uuid);
	if (meter) return { meter };
	const spec = labParts.find(s => s.model === props[labKey] || s.deviceId === uuid);
	if (spec) return { spec };
	// A converted physical symbol may only retain its catalogue identity.
	// Never infer a model from the designator, displayed value or pin count.
	const code = String(props['Supplier Part'] ?? '').trim();
	const mpn = String(props['Manufacturer Part'] ?? '').trim();
	if (props[labKey] || (!code && !mpn)) return;
	const matches = labParts.filter(s => {
		const { match } = definition(s.model);
		return match.footprint !== 'virtual' && (!code || code === match.lcsc) && (!mpn || mpn === match.mpn);
	});
	if (matches.length === 1) return { spec: matches[0] };
}

async function inspect(id: string) {
	const api = eda.sch_PrimitiveComponent;
	let item = await api.get(id);
	if (!item) {
		const attr = await eda.sch_PrimitiveAttribute?.get?.(id);
		if (!attr || !['Designator', 'Name', 'Value'].includes(attr.getState_Key())) return;
		id = attr.getState_ParentPrimitiveId();
		item = await api.get(id);
	}
	if (!item) return;
	const found = identify(item);
	if (!found) return;
	const { meter, spec } = found;
	const device = spec && definition(spec.model);
	const pads = await api.getAllPinsByPrimitiveId(id);
	if (!pads?.length) return;
	const pins = pads.map(pin => {
		const number = String(pin.getState_PinNumber());
		const name = String(pin.getState_PinName() ?? '').trim();
		const registered = device?.pins.find(p => p.number === number);
		const probe = meter?.pins[Number(number) - 1];
		const expected = registered?.label ?? probe?.name;
		let advice: Advice;
		if (!expected || (name && name !== expected))
			advice = ['待核对', expected ? `当前名称与登记端子 ${expected} 不符，请先核对映射。` : '此脚号没有匹配的模型端子。'];
		else if (probe)
			advice = probe.role === 'reference' ? ['参考地', '接被测电路的 GND。']
				: [meter === scope ? '模拟输入' : '数字输入', '并接到待测信号线上。未使用的通道可留空。'];
		else advice = advise(device!, registered!.role, Number(number));
		return { number, name: name || expected || '—', purpose: advice[0], connection: advice[1] };
	}).sort((a, b) => Number(a.number) - Number(b.number));
	return {
		ref: item.getState_Designator() || '未编号',
		title: spec?.title ?? meter!.title,
		category: spec?.category ?? '仪器仪表',
		overview: device ? overview(device) : '四通道高阻输入 · 共用参考地。每个通道可单独选择待测节点。',
		pins,
	};
}

let latest: Awaited<ReturnType<typeof inspect>>;
let subscription: { cancel: () => void } | undefined;
let selection = 0;
let opening: Promise<boolean> | undefined;
function publish() {
	if (latest) eda.sys_MessageBus.publish(state, latest);
}

async function open() {
	const frame = eda.sys_IFrame;
	if (!subscription)
		subscription = eda.sys_MessageBus.subscribe(request, publish);
	if (await frame.isIFrameAlreadyExist(frameId) && await frame.showIFrame(frameId))
		return true;
	const area = eda.sys_Window.getViewportSize();
	const width = Math.max(280, Math.min(area.width - 32, 650));
	const height = Math.max(240, Math.min(area.height - 96, 580));
	return frame.openIFrame('/iframe/pin-guide.html', width, height, frameId, {
		title: 'Prelude · 引脚与接线', grayscaleMask: false, maximizeButton: true, minimizeButton: true,
		minimizeStyle: 'collapsed',
		buttonCallbackFn: button => { if (button === 'close') detach(); },
	});
}

function detach() {
	subscription?.cancel();
	subscription = undefined;
	latest = undefined;
}

export async function showPinGuide(primitiveId: string): Promise<boolean> {
	const token = ++selection;
	const project = await eda.dmt_Project?.getCurrentProjectInfo?.();
	const data = await inspect(primitiveId);
	if (!data || token !== selection) return false;
	if (project && (await eda.dmt_Project.getCurrentProjectInfo())?.uuid !== project.uuid)
		return false;
	if (token !== selection) return false;
	latest = data;
	try {
		opening ??= open().finally(() => { opening = undefined; });
		if (!await opening) throw new Error('无法打开引脚说明，请关闭旧窗口后重试');
		if (token === selection) publish();
		return true;
	}
	catch (error) {
		detach();
		throw error;
	}
}
