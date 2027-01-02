import type { PidStatus } from '../../kernel/port.ts';
import type { PlantConfig, PlantReading } from '../plants/index.ts';
import { Communication, type BusOptions } from './communication.ts';
import { PulseMeter, response, type Level, type Point } from './metrics.ts';

export const modules = ['static', 'transient', 'pwm', 'pid', 'bus', 'plant'] as const;
export interface CaptureOptions extends BusOptions {
	modules: (typeof modules[number])[];
	net: string;
	negative: string;
	ref?: string;
	drive?: string;
	intervalUs: number;
	target?: number;
	band: number;
	limitMa?: number;
}
export interface SampleSource {
	voltage: (net: string, negative: string) => Level;
	current?: () => Level;
	pid?: () => PidStatus | undefined;
	plant?: (us:number, v:Level) => PlantReading;
	control?: () => PlantConfig | undefined;
}

export function captureOptions(raw: Partial<CaptureOptions>, nets: ReadonlySet<string>): CaptureOptions {
	if (!Array.isArray(raw.modules) || !raw.modules.length || raw.modules.some(m => !modules.includes(m))
		|| new Set(raw.modules).size !== raw.modules.length) throw Error('请勾选要开启的分析模块，不能重复');
	const { net, negative = 'GND', ref, drive, cs, protocol, target, timeoutUs, limitMa, threshold = 1.65,
		intervalUs = 10, band = 0.05, baud = 115200, mode = 0 } = raw;
	if (!net || !nets.has(net) || !nets.has(negative) || net === negative || (drive !== undefined && !nets.has(drive))
		|| (cs !== undefined && !nets.has(cs))) throw Error('测量网络无效，请重新选择信号和参考地');
	if (!Number.isFinite(threshold) || !Number.isFinite(intervalUs) || intervalUs < 0.01 || intervalUs > 1e6
		|| !Number.isFinite(band) || band <= 0 || (target !== undefined && !Number.isFinite(target))
		|| [timeoutUs,limitMa].some(n => n !== undefined && (!Number.isFinite(n) || n <= 0))) throw Error('请检查阈值、容差和采样间隔（0.01～1000000 µs）');
	if (raw.modules.includes('bus')) {
		if (!protocol || !['uart','spi','i2c'].includes(protocol) || !Number.isInteger(baud) || baud < 50 || baud > 1e7
			|| ![0,1,2,3].includes(mode)) throw Error('请核对协议、波特率与 SPI 模式');
		const lines = [net, negative, ...(protocol === 'uart' ? [] : [drive]), ...(cs ? [cs] : [])];
		if (lines.includes(undefined) || new Set(lines).size !== lines.length || (cs && protocol !== 'spi'))
			throw Error('请选择互不相同的数据线、时钟、片选和参考地');
	}
	return { modules:[...raw.modules], net, negative, ref, drive, cs, protocol, target, timeoutUs, limitMa, threshold, intervalUs, band, baud, mode };
}

// Independent observers only exist when requested. Never impose a new solver
// deadline. A trace records actual event times, not interpolated samples.
export class AnalysisCapture {
	readonly options: CaptureOptions;
	private source: SampleSource;
	private pulse?: PulseMeter;
	private bus?: Communication;
	private trace: Point[] = [];
	private head = 0;
	private last?: Point;
	private next = 0;
	private clipped = false;
	private plant?: PlantReading;
	private events: { us:number; message:string; ref?:string }[] = [];
	private over = false;
	private since?: number;
	private scanWindow?: { min:number; max:number; valid:boolean };

	beginScanWindow() {
		this.scanWindow = {min:Infinity, max:-Infinity, valid:true};
	}
	endScanWindow() {
		const w = this.scanWindow;
		this.scanWindow = undefined;
		return w?.valid && Number.isFinite(w.min) ? { min:w.min, max:w.max } : { min:null, max:null };
	}

	constructor(options: CaptureOptions, source: SampleSource) {
		this.options = options;
		this.source = source;
		if (options.modules.includes('pwm')) this.pulse = new PulseMeter(options.threshold);
		if (options.modules.includes('bus')) this.bus = new Communication(options);
	}

	mark(us: number, message: string, ref?: string, step = false) {
		this.events.push({ us, message, ref });
		if (this.events.length > 64) this.events.shift();
		if (step) {
			this.since = us;
			this.next = us;
			if (this.pulse) this.pulse = new PulseMeter(this.options.threshold);
		}
	}

	push(us: number, force = false) {
		const { options:o, source:s } = this;
		const v = s.voltage(o.net, o.negative);
		const w = this.scanWindow;
		if (w) {
			if (v == null) w.valid = false;
			else {
				w.min = Math.min(w.min,v);
				w.max = Math.max(w.max,v);
			}
		}
		const drive = o.drive ? s.voltage(o.drive, o.negative) : v;
		this.bus?.push(us, v, drive, o.cs ? s.voltage(o.cs, o.negative) : null);
		if (s.plant) this.plant = s.plant(us, drive);
		const due = force || us >= this.next;
		const ma = s.current && (due || this.pulse || o.limitMa !== undefined) ? s.current() : undefined;
		this.pulse?.push(us, drive, ma ?? null);
		if (o.limitMa !== undefined && ma != null) {
			const over = Math.abs(ma) > o.limitMa;
			if (over !== this.over) this.mark(us, over ? '超过电流阈值' : '电流恢复', o.ref);
			this.over = over;
		}
		if (!due) return;
		const pid = s.pid?.();
		const point: Point = { us, v, ma, drive: o.drive ? drive : undefined, target: pid?.target ?? o.target,
			feedback:pid?.feedback, duty:pid?.duty, saturated:pid?.saturated, value:this.plant?.value };
		if (this.plant && !pid) point.duty = 100 * this.plant.duty;
		if (o.modules.length === 1 && o.modules[0] === 'static') this.trace[0] = point;
		else if (this.last?.us === us && this.trace.length) this.trace[(this.head + this.trace.length - 1) % this.trace.length] = point;
		else if (this.trace.length < 2048) this.trace.push(point);
		else {
			this.clipped = true;
			this.trace[this.head] = point;
			this.head = (this.head + 1) % this.trace.length;
		}
		this.last = point;
		this.next = us + o.intervalUs;
	}

	points() { return this.trace.slice(this.head).concat(this.trace.slice(0, this.head)); }
	summary() {
		const o = this.options, points = this.points(), target = this.last?.target;
		const control = this.source.control?.();
		const truncated = this.clipped && (this.since === undefined || points[0].us > this.since);
		const transient = o.modules.includes('transient') || o.modules.includes('pid');
		return {
			options:o, count:points.length, clipped:this.clipped, latest:this.last, events:this.events.slice(),
			pwm:this.pulse?.read(), bus:this.bus?.read(), plant:this.plant, pid:this.source.pid?.(),
			response:!transient || target == null ? undefined
				: response(points, target, o.band, this.since, truncated),
			plantResponse:control?.mode !== 'firmware' && control?.target != null && control.band != null
				? response(points.map(p => ({us:p.us, v:p.value ?? null})), control.target, control.band, this.since, truncated)
				: undefined,
		};
	}
}
