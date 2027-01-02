import { regulatorSpec } from '../../core/devices/power.ts';
import { isSchematic } from './automation.ts';
import { sourceActive } from './source-simulation.ts';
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
	if (def.category === 'resistor') return ['电阻端子', '无极性。串入支路，在原图的值属性核对阻值。'];
	if (def.category === 'led') return role === 'A' ? ['阳极 A', '接驱动端，支路需串联限流电阻。'] : ['阴极 K', '接回流端，检查极性。'];
	if (def.category === 'buck' || def.category === 'boost') {
		const buck = def.category === 'buck';
		const pins: Record<string, Advice> = {
			VIN: ['输入', buck ? '接 5V。' : '接 3V3 和电感输入端。'],
			GND: ['地', '接 GND，与反馈电阻和输出电容共地。'],
			EN: ['使能', '接输入电源或上拉。接地停振。'],
			FB: ['反馈', '接输出分压中点，目标 1 V。'],
			SW: ['开关节点', buck ? '接电感输入和二极管 K，A 接地。' : '接电感输出和二极管 A，K 接输出。'],
		};
		return pins[role];
	}
	if (def.category === 'opamp') {
		const pins: Record<string, Advice> = {
			INP: ['同相输入', '接输入信号或偏置。'], INN: ['反相输入', '从 OUT 接负反馈。'],
			VCC: ['供电', '接 5V 或 3V3。'], GND: ['地', '接 GND。'], OUT: ['输出', '接反馈和负载，避免直接连接电源。'],
		};
		return pins[role];
	}
	if (def.category === 'switch') return [number < 3 ? '触点 A' : '触点 B', '1、2 同侧，3、4 同侧。运行或暂停时单击开关，切换两侧通断。'];
	if (def.id === 'ti.ne555') {
		const pins: Record<string, Advice> = {
			VCC: ['供电', '接 5V，与 3V3 分开。'], GND: ['地', '接 GND。'],
			TRIG: ['触发', '低于 CONT 一半时置位，不能悬空。'], RESET: ['复位', '低有效，不用复位时接 5V。'],
			THRES: ['阈值', '接定时电容，高于 CONT 时复位。'], CONT: ['控制电压', '可留空，内部参考约为电源的 2/3，也可接旁路电容到地。'],
			DISCH: ['放电', '输出为低时导通到地。不使用放电通路可留空，使用时接定时电阻，不能直连电源。'], OUT: ['输出', '可经限流电阻驱动 LED。'],
		};
		return pins[role];
	}
	if (def.category === 'mosfet') {
		if (role === 'G') return ['栅极', '接控制输出，建议用电阻下拉至源极，避免悬空。'];
		return role === 'S' ? ['源极', '接 GND。'] : ['漏极', '接负载低端。感性负载需在两端反向并联续流二极管。'];
	}
	if (def.category === 'inlet' && role === 'VBUS') return ['供电正端', '接输入电源网络。在器件与引脚映射中配置电压和限流，运行时单击切换。'];
	if (def.category === 'eload' && role === 'P') return ['负载正端', '接待测输出，GND 接地。在器件与引脚映射中设置负载。'];
	if (def.category === 'highside' && role !== 'GND') return [role, role === 'PWM' ? '接主控 PWM 输出并加下拉。' : role === 'SW' ? '接电感和续流二极管阴极。' : '接输入电源。'];
	if (def.category === 'regulator' && role !== 'GND')
		return role === 'IN' ? ['输入', '接 5V 或受控电源。'] : ['稳压输出', def.id === 'generic.ldo33' ? '请使用独立网名，避免接入固定电源。' : '接负载和输出电容，不能再并接其他电源。'];
	if (def.category === 'diode') return role === 'K' ? ['阴极 K', '符号竖线端。'] : ['阳极 A', '正向电流从 A 到 K。'];
	if (def.category === 'capacitor' || def.category === 'inductor')
		return ['端子 ' + number, '在值中填写带单位的标称量。电流以 1 脚流向 2 脚为正。'];
	if (def.category === 'mcu') {
		const target = targets.get(def.id);
		if (target.power.includes(number)) {
			const what = role === 'NRST' ? '复位' : role === 'EN' ? '使能' : '供电与偏置';
			return [what, '请接 3V3，可由稳压输出或已确认的供电入口供电。'];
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
	if (def.category === 'resistor') return '无极性 · 在原图的值属性设置阻值。';
	if (def.category === 'led') return '绿光 LED · 1 脚为阴极 K，2 脚为阳极 A。';
	if (def.category === 'buck' || def.category === 'boost') return '50 kHz 开关模型 · 需外接电感、二极管、输出电容和反馈分压。';
	if (def.category === 'opamp') return '单电源运放 · 可接负反馈，输出受供电和负载限制。';
	if (def.id === 'ti.ne555') return '5V 定时器 · RESET 低电平优先。TRIG 置位，THRES 复位，低输出时 DISCH 导通。';
	if (def.category === 'mosfet') return 'N 沟道低侧开关 · 模型在 VGS 达到 2 V 时导通，含体二极管。';
	if (def.category === 'regulator') {
		const r = regulatorSpec(def.id);
		return r.volts + ' V 稳压 · 模型压差 ' + r.dropout + ' V，限流约 ' + Math.round(r.limit * 1000) + ' mA。';
	}
	if (def.category === 'inlet') return '默认断开 · 5 V / 500 mA。USB-C 高压档仅模拟已协商的结果。';
	if (def.category === 'highside') return 'PWM 高侧开关，2 V 开通，需外接续流二极管与 LC。';
	if (def.category === 'eload') return '电子负载 · 启动后单击切换，默认 100 mA 恒流。';
	if (def.category === 'capacitor') return '理想电容 · 填写容量，如 100nF。纯电路从上电开始，带主控时取直流初态。';
	if (def.category === 'inductor') return '理想电感 · 填写电感量，如 10mH。开关断开时要有续流路径。';
	if (def.category === 'diode') return '硅二极管 · 正向导通压降约 0.7 V。';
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
	const meter = [logic, scope].find(m => m.model === props['Prelude Instrument'] || m.deviceId === uuid);
	if (meter) return { meter };
	const spec = labParts.find(s => s.model === props[labKey] || s.deviceId === uuid);
	if (spec) return { spec };
	// A regular library symbol can be identified by its catalogue entry.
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

let latest: { page: IDMT_EditorDocumentItem; data: NonNullable<Awaited<ReturnType<typeof inspect>>> } | undefined;
let subscription: { cancel: () => void } | undefined;
let selection = 0;
let opening: Promise<boolean> | undefined;
async function publish() {
	const snapshot = latest;
	if (!snapshot || !await sourceActive(snapshot.page) || snapshot !== latest) return false;
	eda.sys_MessageBus.publish(state, snapshot.data);
	return true;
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
	const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
	if (!isSchematic(doc) || token !== selection) return false;
	const page = { ...doc };
	const data = await inspect(primitiveId);
	if (!data || !await sourceActive(page) || token !== selection) return false;
	latest = { page, data };
	try {
		opening ??= open().finally(() => { opening = undefined; });
		if (!await opening) throw new Error('无法打开引脚说明，请关闭旧窗口后重试');
		return token === selection && await publish();
	}
	catch (error) {
		if (token === selection) detach();
		throw error;
	}
}
