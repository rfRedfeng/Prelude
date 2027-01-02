import { AnalysisCapture, captureOptions, type CaptureOptions } from '../../../core/analysis/capture.ts';
import type { AnalysisSeries, AnalysisSummary } from '../../../core/analysis/report.ts';
import { timerReference } from '../../../core/analysis/theory.ts';
import { createPlant, thermalFeedback, type PlantConfig } from '../../../core/plants/index.ts';
import { resolveConfig } from '../../../core/plants/config.ts';
import type { Board } from '../board.ts';
import { branchReadings, resistorReadings } from '../readings.ts';
import type { Simulation } from '../session.ts';
import extension from '../../extension.json' with { type: 'json' };

export type Options = CaptureOptions & { plant?: PlantConfig; sensor?: string; mcu?: string };
export const now = (s:Simulation) => s.cpu.cycles() / s.cpu.cycles_per_us();
export function networks(board: Board) {
	const nets = new Set(['GND']);
	for (const part of board.parts)
		for (const net of part.nets.slice(1)) if (net && !net.startsWith('\0')) nets.add(net);
	return nets;
}

export function byRef(board:Board, ref:string) {
	const parts = board.parts.filter(p => p.ref === ref);
	if (!ref || parts.length !== 1) throw Error('找不到唯一器件，请核对位号');
	return parts[0];
}

export function wire(sim:Simulation) {
	if (!sim.engine || !('clock' in sim.engine)) throw Error('当前求解器未提供网络测量');
	return sim.engine;
}

function readCurrent(sim: Simulation, ref?: string) {
	if (!ref) return;
	const { uid, model } = byRef(sim.board, ref);
	if (model === 'R') return () => sim.state.loads.find(r => r.uid === uid)?.ma ?? null;
	if (model === 'LED') return () => sim.state.currents.get(uid) ?? null;
	const selected = new Set([uid]);
	// Use the same first path as the branch table. A missing measurement is
	// unknown, never an invented zero.
	return () => wire(sim).measurements(selected)[0]?.ma ?? null;
}

export function prepare(sim: Simulation, request: Partial<Options>, randomized: ReadonlyMap<string, unknown>) {
	const opts = captureOptions(request, networks(sim.board));
	const engine = wire(sim);
	const current = readCurrent(sim, opts.ref);
	if (opts.limitMa !== undefined && !current) throw Error('电流阈值需要指定监测器件');
	const usePid = opts.modules.includes('pid');
	const chip = sim.processors?.find(c => c.binding.part.ref === (request.mcu ?? sim.board.mcu.ref));
	if (usePid && (!chip || (sim.board.controllers.length > 1 && !request.mcu))) throw Error('请选择要观察的主控');
	const plant = opts.modules.includes('plant') ? resolveConfig(request.plant!) : undefined;
	const sensor = request.sensor;
	if (sensor && plant?.kind !== 'thermal') throw Error('仅温控实验支持绑定温度传感器');
	if (sensor) {
		const { uid } = byRef(sim.board, sensor);
		// Preflight before replacing the previous observer, without mutating a sensor.
		thermalFeedback(sim.sensorFor(uid), randomized.has(uid));
	}
	return { opts, plant, current, sensor, chip: usePid ? chip : undefined, engine };
}

export class Acquisition {
	readonly capture: AnalysisCapture;
	private sim: Simulation;
	private pid?: ReturnType<typeof prepare>['chip'];
	private feedback?: ReturnType<typeof thermalFeedback>;
	private model?: ReturnType<typeof createPlant>;
	private plantConfig?: PlantConfig;
	private sensor?: string;
	private error?: string;
	private lastAck?: number;
	private powered = new Map<string, boolean>();
	private readonly runId: string;
	private readonly sheet: string;
	readonly sweep: AnalysisSummary['sweep'] = [];

	constructor(sim: Simulation, r: ReturnType<typeof prepare>, runId: string, sheet: string) {
		this.sim = sim;
		this.sheet = sheet;
		this.runId = runId;
		this.pid = r.chip;
		this.sensor = r.sensor;
		if (r.sensor) this.feedback = thermalFeedback(sim.sensorFor(byRef(sim.board, r.sensor).uid));
		if (r.plant) {
			this.plantConfig = r.plant;
			this.model = createPlant(r.plant, this.feedback);
		}
		this.capture = new AnalysisCapture(r.opts, {
			voltage: (a,b) => r.engine.readVoltage(a,b), current:r.current,
			pid:r.chip ? () => r.chip!.cpu.pidStatus?.() : undefined,
			plant:this.model?.sample,
			control:this.model ? () => this.plantConfig : undefined,
		});
		if (r.opts.modules.some(m => m !== 'static')) {
			sim.analysisSample = us => {
				try {
					this.capture.push(us);
					for (const p of sim.processors ?? []) {
						const ref = p.binding.part.ref;
						if (this.powered.get(ref) !== p.powered && (this.powered.has(ref) || !p.powered))
							this.capture.mark(us, p.powered ? '恢复供电' : '欠压复位', ref);
						this.powered.set(ref, p.powered);
					}
					if (this.pid) {
						const ack = this.pid.cpu.pidStatus?.()?.ack;
						if (ack && ack !== this.lastAck) this.capture.mark(us, '固件确认 PID #' + ack, this.pid.binding.part.ref, true);
						this.lastAck = ack;
					}
				}
				catch (e) {
					this.error = '采集已停用 · ' + String(e);
					this.close();
				}
			};
		}
		try {
			if (sim.sampleCount > 0 && sim.analysisSample) this.capture.push(now(sim), true);
		}
		catch (error) { this.close(); throw error; }
	}

	close() {
		this.sim.analysisSample = undefined;
		this.feedback?.restore();
	}

	updatePlant(patch: Partial<PlantConfig>) {
		if (!this.model || !this.plantConfig) throw Error('请先开启实验对象');
		this.model.update(patch);
		this.plantConfig = { ...this.plantConfig, ...patch };
		this.capture.mark(now(this.sim), '更新实验对象参数', undefined, true);
	}

	tune(ref:string, request:Record<string,unknown>) {
		const chip = this.pid?.cpu;
		if (!ref || this.pid?.binding.part.ref !== ref || !chip?.pidStatus?.()) throw Error('请开启 PID 并等待目标固件登记调参接口');
		const { kp,ki,kd,target } = request;
		if (!chip.setInput?.('pid', JSON.stringify({ kp,ki,kd,target }))) throw Error('固件未接受 PID 请求');
		const status = chip.pidStatus();
		this.capture.mark(now(this.sim), '请求 PID #' + status?.seq, ref);
		return status;
	}

	report(): AnalysisSeries {
		const s = this.sim, board = s.board, e = wire(s);
		if (this.capture.options.modules.length === 1 && this.capture.options.modules[0] === 'static' && s.sampleCount > 0)
			this.capture.push(now(s), true);
		const stats = this.capture.summary(), opts = stats.options;
		const dc = opts.modules.includes('static') && s.sampleCount > 0;
		const warnings = [...s.state.warnings];
		if (!s.sampleCount) warnings.push('尚无已求解样本');
		if (this.error) warnings.push(this.error);
		if (this.feedback?.clipped) warnings.push('温度已超出传感器范围');
		if (this.feedback && !this.feedback.active) warnings.push('传感器输入已由其他操作接管');
		if (stats.clipped) warnings.push('仅保留最近 2048 点');
		if (stats.plantResponse?.oscillating) warnings.push('实验对象多次穿越容差带，观察期内未回稳');
		if (stats.response?.oscillating) warnings.push('多次穿越容差带，观察期内未回稳');
		if (stats.response?.saturated || stats.pid?.saturated || stats.plant?.saturated) warnings.push('控制输出达到限幅');
		if (stats.plant?.floating) warnings.push('实验驱动悬空');
		if (stats.plant?.stalled) warnings.push('电机堵转');
		if (stats.bus?.timeout) warnings.push('总线超过设定的空闲时间');
		if (stats.bus?.clipped) warnings.push('总线仅统计保留的边沿');
		if (stats.bus?.errors) warnings.push('总线出现帧错误或非预期 NACK');
		if (this.pid && !stats.pid) warnings.push('当前固件未登记调参接口，仅显示网络实测值');
		if (stats.pid && stats.pid.seq !== stats.pid.ack) warnings.push('等待固件确认参数');
		if (stats.latest?.v === null) warnings.push('测点悬空或信号未知');
		const summary: AnalysisSummary = {
			...stats, runId:this.runId, version:extension.version, sheetVersion:this.sheet, us:now(s),
			firmware:board.controllers.map(({part:p}) => ({ref:p.ref,profile:p.profile,name:s.files.get(p.uid)?.split(/[\\/]/).pop() ?? ''})),
			parts:board.parts.map(p => ({
				ref:p.ref, profile:p.profile, ohms:s.electrical.resistance.get(p.uid) ?? p.ohms, henries:p.henries,
				farads:e.capacitance.get(p.uid) ?? p.farads, power:e.power(p.uid) ?? p.power,
				closed:p.power || p.model === 'SW' ? s.closed.has(p.uid) : undefined,
			})),
			nodes:dc ? [...networks(board)].map(net => ({net, v:e.readVoltage(net,'GND')})) : undefined,
			branches:dc ? [...branchReadings(s), ...resistorReadings(board,s.state.loads)].map(b => ({
				...b, ref:b.ref ?? '?',
			})) : undefined,
			theory:stats.pwm ? timerReference(board,opts.drive ?? opts.net,s.electrical.resistance,e.capacitance) : undefined,
			warnings, sweep:this.sweep.slice(), plantConfig:this.plantConfig, sensor:this.sensor, mcu:this.pid?.binding.part.ref,
		};
		return { summary, points:this.capture.points() };
	}
}
