import type { AnalysisReport, AnalysisSeries } from '../../../core/analysis/report.ts';
import { exportReport } from '../../../core/analysis/export.ts';
import { pidFields } from '../../../kernel/pid-profile.ts';
import { plantDefaults, plantProfiles } from '../../../core/plants/index.ts';
import type { Simulation } from '../session.ts';
import type { Board } from '../board.ts';
import { byRef, networks, prepare, Acquisition, type Options } from './acquisition.ts';
import { Presets } from './presets.ts';
import { scan, type SweepPort } from './sweep.ts';

export interface Context extends SweepPort {
	startPaused?: () => Promise<Context>;
	board: Board;
	sim?: Simulation;
	runId?: string;
	sheet: string;
	state: string;
	randomized: ReadonlyMap<string,unknown>;
}

function catalogue(ctx:Context) {
	const { board, sim } = ctx;
	return {
		nets:[...networks(board)].sort(),
		parts:board.parts.map(p => ({ref:p.ref,model:p.model,profile:p.profile, mode:p.power && 'mode' in p.power ? p.power.mode : undefined})),
		controllers:board.controllers.map(({part}) => ({ref:part.ref, pid:sim?.processors?.find(p => p.binding.part.uid === part.uid)?.cpu.pidStatus?.()})),
		sensors:board.sensors.filter(p => sim?.sensorFor(p.uid)?.inputs.some(f => f.name === 'temperature')).map(p => p.ref),
		pidFields, plantProfiles,
		plants:Object.fromEntries(plantProfiles.map(({kind}) => [kind,plantDefaults(kind)])),
	};
}

export class Workbench {
	private live?: Acquisition;
	private revision = 0;
	captureRevision = 0;

	// A paused panel can poll without serializing thousands of unchanged samples.
	stamp(ctx:Context) {
		return JSON.stringify([this.revision,ctx.runId,ctx.sheet,ctx.state,ctx.sim?.sampleCount]);
	}
	private baseline?: AnalysisSeries;
	private config?: Partial<Options>;
	private stopped?: AnalysisSeries;

	stop() {
		this.revision++;
		this.captureRevision++;
		try { if (this.live) this.stopped = this.live.report(); }
		catch { this.stopped = undefined; }
		finally {
			this.live?.close();
			this.live = undefined;
		}
	}

	reset() {
		this.revision++;
		this.captureRevision++;
		this.live?.close();
		this.live = this.baseline = this.config = this.stopped = undefined;
	}

	private open(c: Context, config:Partial<Options>) {
		const s = c.sim!;
		const r = prepare(s, config, c.randomized);
		if (this.baseline) {
			const {sheetVersion,options} = this.baseline.summary;
			if (c.sheet !== sheetVersion || options.net !== r.opts.net || options.negative !== r.opts.negative) this.baseline = undefined;
		}
		this.captureRevision++;
		this.live?.close();
		this.live = undefined;
		this.stopped = undefined;
		this.live = new Acquisition(s, r, c.runId!, c.sheet);
		this.config = {...r.opts, mcu:r.chip?.binding.part.ref, plant:r.plant, sensor:r.sensor};
	}

	private series(ctx:Context): AnalysisReport | undefined {
		const data = this.live?.report() ?? this.stopped;
		if (!data || (ctx.runId && data.summary.runId !== ctx.runId) || ctx.sheet !== data.summary.sheetVersion) return;
		return { ...data, baseline:this.baseline };
	}

	state(ctx:Context, plot = false) {
		const result = this.series(ctx);
		return { runId:ctx.runId ?? null, state:ctx.state, enabled:!!this.live, hasBaseline:!!this.baseline,
			captureRevision:this.captureRevision, config:this.config, ...catalogue(ctx), report:result?.summary,
			...(plot && result ? { points:result.points, baseline:result.baseline } : {}) };
	}

	async command(ctx:Context, request:Record<string,unknown>) {
		const {op} = request, sim = ctx.sim;
		if (op === 'state') return this.state(ctx);
		if (op !== 'report' && op !== 'export') this.revision++;
		if (op === 'disable') {
			this.reset();
			return { enabled:false };
		}
		if (op === 'export' || op === 'report') {
			const data = this.series(ctx);
			if (!data) throw Error('请先开启采集');
			if (op === 'report') return data.summary;
			if (request.format !== 'json' && request.format !== 'html' && request.format !== 'csv') throw Error('请选择 HTML、CSV 或 JSON');
			return exportReport(data, request.format);
		}
		if (!sim || !ctx.runId || !['paused','running'].includes(ctx.state)) throw Error('请先在当前原理图启动联算');
		if (op === 'configure') {
			this.open(ctx,request);
			return { enabled:true, config:this.config };
		}
		const a = this.live;
		if (!a) throw Error('当前运行尚未开启采集');
		if (op === 'baseline') {
			const data = a.report();
			if (data.points.length < 2) throw Error('至少需要两个采样点才能保留基线');
			this.baseline = data;
			return { count:data.points.length, runId:ctx.runId };
		}
		if (op === 'clear') {
			this.open(ctx,this.config!);
			return { cleared:true };
		}
		if (op === 'pid') return { pid:a.tune(String(request.ref ?? ''),request) };
		if (op === 'plant') {
			if (!request.plant || typeof request.plant !== 'object' || Array.isArray(request.plant)) throw Error('请提供实验参数');
			a.updatePlant(request.plant);
			this.captureRevision++;
			this.config!.plant = a.report().summary.plantConfig;
			return { plant:this.config!.plant };
		}
		if (op === 'sweep') {
			if (ctx.state !== 'paused') throw Error('请先暂停联算，再执行定时扫描');
			return { rows:await scan(sim,a,request,ctx) };
		}
		throw Error('未知分析操作');
	}
}

export const panelId = 'preludeAnalysis';
export const panelTopic = 'prelude-analysis-v1';
const titles = {
	setup:'模块与测点',static:'静态工作点',transient:'瞬态与波形对比',sweep:'负载、输入与参数扫描',
	pwm:'PWM 与占空比',pid:'固件 PID 调参',plant:'被控对象建模',bus:'通信质量',report:'分析报告与导出',
};
const channel = (tool:string) => tool === 'setup' ? '' : '-' + tool;

export class AnalysisPanel {
	private opened = new Set<string>();
	private serial = 0;
	private presets = new Presets();

	async open(tool:string) {
		if (!Object.hasOwn(titles,tool)) throw Error('未知分析工具');
		const suffix = channel(tool), id = panelId + suffix;
		const frames = eda.sys_IFrame;
		if (await frames.isIFrameAlreadyExist(id) && await frames.showIFrame(id)) {
			this.opened.add(id);
			await eda.sys_MessageBus.publish(panelTopic + suffix,{tab:tool,refresh:true});
			return;
		}
		const {width,height} = eda.sys_Window.getViewportSize();
		const path = suffix ? '/dist/analysis'+suffix+'.html' : '/iframe/analysis.html';
		if (!await frames.openIFrame(path, Math.min(width-24,1000), Math.min(height-100,680), id, {
			title:'Prelude · '+titles[tool as keyof typeof titles],grayscaleMask:false,maximizeButton:true,minimizeButton:true,minimizeStyle:'collapsed',
		})) throw Error('无法打开分析面板，请核对扩展资源');
		this.opened.add(id);
	}

	async close() {
		const ids = [...this.opened];
		this.opened.clear();
		await Promise.allSettled(ids.map(async id => {
			if (await eda.sys_IFrame.isIFrameAlreadyExist(id)) await eda.sys_IFrame.closeIFrame(id);
		}));
	}

	async receive(q:Record<string,unknown>, ctx:Context, bench:Workbench, page:{frame:string;project:string}) {
		const tab = q.tool ?? 'setup';
		if (typeof tab !== 'string' || !Object.hasOwn(titles,tab)) return;
		const reply = (data:object) => eda.sys_MessageBus.publish(panelTopic + channel(tab), { ...page, serial:++this.serial, id:q.id, ...data });
		try {
			if (q.op === 'poll' && q.stamp === bench.stamp(ctx) && q.project === page.project && q.frame === page.frame)
				return await reply({ unchanged:true });
			if (q.op !== 'poll') {
				if (q.frame !== page.frame || q.project !== page.project || q.runId !== (ctx.runId ?? null)) throw Error('运行已变化，请刷新后再试');
				if (q.captureRevision !== undefined && q.captureRevision !== bench.captureRevision)
					throw Error('其他窗口已更改采集，请核对新设置后重试');
				if (q.op === 'startPaused') {
					if (ctx.state !== 'idle' || !ctx.startPaused) throw Error('请确认当前运行状态');
					ctx = await ctx.startPaused();
				}
				else if (q.op === 'advance') {
					if (ctx.state !== 'paused' || typeof q.us !== 'number') throw Error('请在暂停时输入推进微秒数');
					await ctx.advance(q.us);
				}
				else if (q.op === 'preset' || q.op === 'loadPreset') {
					const result = await this.presets.access(q,page);
					return await reply({ tab, ...bench.state(ctx,true), ...result });
				}
				else if (q.op === 'locate') {
					const part = byRef(ctx.board,String(q.ref));
					// Zoom without selecting. A selection could toggle a live switch.
					if (!await eda.dmt_EditorControl.zoomTo(part.x,part.y)) throw Error('当前客户端未提供定位，请按位号查找');
				}
				else {
					const data = await bench.command(ctx,q);
					if ('content' in data && 'format' in data) {
						const mime = {html:'text/html',csv:'text/csv',json:'application/json'}[data.format];
						await eda.sys_FileSystem.saveFile(new Blob([data.content],{type:mime}), 'Prelude-analysis.'+data.format);
					}
				}
			}
			return await reply({ tab, stamp:bench.stamp(ctx), ...bench.state(ctx,true),
				notice:q.op === 'poll' ? undefined : q.op === 'pid' ? '参数已提交，等待固件确认' :
					q.op === 'export' ? '已调用文件保存窗口' : '操作完成' });
		}
		catch (e) { return reply({error:e instanceof Error ? e.message : String(e)}); }
	}
}
