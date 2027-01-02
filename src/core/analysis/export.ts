import type { AnalysisReport, AnalysisSeries, AnalysisSummary } from './report.ts';
import type { Point } from './metrics.ts';

type Format = 'html' | 'csv' | 'json';
type Cell = string | number | null | undefined;
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const num = (n: number) => String(Number(n.toPrecision(6)));
function safe(v: Cell) {
	const text = typeof v === 'number' ? (finite(v) ? num(v) : '—') : v ?? '—';
	return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}
function csvCell(v: Cell) {
	if (v == null || (typeof v === 'number' && !finite(v))) return '';
	if (typeof v === 'number') return String(v);
	const text = /^[\s\u0000-\u001f]*[=+@-]/u.test(v) ? "'" + v : v;
	return '"' + text.replaceAll('"','""') + '"';
}
function csv(report: AnalysisReport) {
	const rows = ['series,run_id,net,reference,time_us,voltage_v,current_ma,drive_v,target_v,feedback_v,duty_pct,plant_value,plant_unit'];
	function append(id: string, { summary:s, points }: AnalysisSeries) {
		for (const p of points)
			rows.push([id, s.runId, s.options.net, s.options.negative, p.us, p.v, p.ma, p.drive,
				p.target, p.feedback, p.duty, p.value, s.plant?.unit].map(csvCell).join(','));
	}
	append('current',report);
	if (report.baseline) append('baseline',report.baseline);
	return rows.join('\r\n') + '\r\n';
}

function table(title: string, headers: string[], rows: Cell[][]) {
	if (!rows.length) return '';
	const line = (cells: Cell[], tag: 'th'|'td') =>
		'<tr>' + cells.map(v => '<' + tag + '>' + safe(v) + '</' + tag + '>').join('') + '</tr>';
	return '<h3>' + safe(title) + '</h3><div class="scroll"><table><thead>' + line(headers,'th') +
		'</thead><tbody>' + rows.map(row => line(row,'td')).join('') + '</tbody></table></div>';
}

interface Curve { points: Point[]; key:keyof Point; color:string; name:string }
const green = '#007a65', blue = '#4068bf', amber = '#b56514';
// Shared time axis in simulation µs. Never stretch a shorter run to the
// duration of the longer run or draw a line across floating samples.
function chart(title: string, lines: Curve[], events: AnalysisSummary['sweep'] = []) {
	const active = lines.filter(l => l.points.some(p => finite(p[l.key])));
	if (!active.length) return '';
	let left = Infinity, right = -Infinity, lo = Infinity, hi = -Infinity;
	for (const { points, key } of active) {
		for (const p of points) {
			const v = p[key];
			if (!finite(p.us) || !finite(v)) continue;
			left = Math.min(left,p.us); right = Math.max(right,p.us);
			lo = Math.min(lo,v); hi = Math.max(hi,v);
		}
	}
	if (!finite(left)) return '';
	const x = (us: number) => right === left ? 475 : 90 + 770 * (us - left) / (right - left);
	const y = (v: number) => hi === lo ? 114 : 208 - 188 * (v - lo) / (hi - lo);
	const ticks = [0,.25,.5,.75,1];
	const h = (lo === hi ? [0] : ticks).map(f => {
		const n = lo + f * (hi - lo), top = y(n);
		return `<path d="M90 ${top}H860" stroke="#dce6ed"/><text x="80" y="${top+4}" text-anchor="end">${num(n)}</text>`;
	}).join('');
	const v = (left === right ? [0] : ticks).map(f => {
		const t = left + f * (right-left);
		return `<text x="${x(t)}" y="231" text-anchor="middle">${num(t)}</text>`;
	}).join('');
	const marks = events.filter(e => e.startUs >= left && e.startUs <= right).map(e =>
		`<path d="M${x(e.startUs)} 20v188" stroke="#899cae" stroke-dasharray="4 4"><title>${safe(e.ref)} · ${safe(e.name)} = ${safe(e.value)}</title></path>`).join('');
	const paths = active.map(({points,key,color}) => {
		let path = '', continuous = false;
		for (const p of points) {
			const n = p[key];
			if (!finite(n) || !finite(p.us)) { continuous = false; continue; }
			// A zero-length stroke with round caps also renders isolated samples.
			path += (continuous ? 'L' : 'M') + x(p.us).toFixed(2) + ' ' + y(n).toFixed(2) + (continuous ? '' : 'h0');
			continuous = true;
		}
		return `<path d="${path}" stroke="${color}" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2"/>`;
	}).join('');
	const legend = active.map(l => `<span style="color:${l.color}">● ${safe(l.name)}</span>`).join('');
	return `<figure><figcaption><b>${safe(title)}</b>${legend}</figcaption><svg role="img" aria-label="${safe(title)}" viewBox="0 0 920 264">${h}${v}${marks}${paths}<text x="475" y="257" text-anchor="middle">仿真时刻 (µs)</text></svg></figure>`;
}

const gainLabels = { kp:'Kp', ki:'Ki', kd:'Kd', target:'目标 V' };
function variedGains(r: AnalysisReport) {
	if (!r.baseline?.summary.pid || !r.summary.pid) return [];
	return (Object.keys(gainLabels) as (keyof typeof gainLabels)[]).filter(k => r.summary.pid![k] !== r.baseline!.summary.pid![k]);
}

function plots(r: AnalysisReport) {
	const changes = variedGains(r);
	const label = (s:AnalysisSummary, key:keyof Point) => {
		const ref = key === 'ma' ? s.options.ref : key === 'duty' ? s.mcu ?? s.plantConfig?.kind
			: key === 'value' ? s.plantConfig?.kind : s.options.net;
		const gain = changes.length === 1 && s.pid ? ' · ' + gainLabels[changes[0]] + ' ' + num(s.pid[changes[0]]) : '';
		return (ref ?? s.options.net) + gain;
	};
	const pair = (key: keyof Point): Curve[] => [
		...(r.baseline ? [{ points:r.baseline.points,key,color:blue,name:'基线 · ' + label(r.baseline.summary,key) }] : []),
		{ points:r.points,key,color:green,name:'本次 · ' + label(r.summary,key) },
	];
	const voltage = pair('v');
	voltage.push({points:r.points,key:'target',color:amber,name:'本次目标'});
	if (r.summary.pid) voltage.push({points:r.points,key:'feedback',color:'#9552ac',name:'固件反馈'});
	const plant = r.summary.plant;
	const values = pair('value').filter(line => line.points === r.points || r.baseline?.summary.plant?.unit === plant?.unit);
	return chart('网络电压 (V)',voltage,r.summary.sweep) + chart('支路电流 (mA)',pair('ma'),r.summary.sweep) +
		chart('占空比 (%)',pair('duty'),r.summary.sweep) + (plant ? chart('实验对象 (' + plant.unit + ')',values) : '');
}

function details(s: AnalysisSummary, title: string) {
	const { options:o, response:r, pwm, bus, pid, plant, theory } = s;
	const modules = {static:'静态',transient:'瞬态',pwm:'PWM',pid:'PID',bus:'通信',plant:'实验对象'};
	const warnings = s.warnings.length ? s.warnings : [
		...(s.clipped ? ['采样缓存已覆盖早期记录'] : []),
		...(bus?.clipped ? ['总线记录已截断'] : []), ...(bus?.timeout ? ['总线空闲超过设定时间'] : []),
		...(r?.oscillating ? ['观察期内反复越界，可能振荡'] : []),
		...(r?.saturated ? ['控制指令持续到达边界'] : []),
		...(pid && pid.seq !== pid.ack ? ['等待固件确认新参数'] : []),
	];
	const parts = [`<section><h2>${safe(title)} · ${safe(o.net)} / ${safe(o.negative)}</h2>`,
		`<p>Prelude v${safe(s.version)}　图纸 ${safe(s.sheetVersion)}　运行 ${safe(s.runId)}</p>`,
		`<p>已启用 ${safe(o.modules.map(m => modules[m] ?? m).join(' · '))}　记录 ${safe(s.count)} 点　采样间隔设置 ${safe(o.intervalUs)} µs　仿真时刻 ${safe(s.us)} µs</p>`,
		...warnings.map(w => '<p class="alert">' + safe(w) + '</p>'),
		table('测量设置',['支路','驱动线','阈值 V','电流上限 mA','目标 V','容差 ±V'],[[o.ref,o.drive,o.threshold,o.limitMa,pid?.target ?? o.target,o.band]]),
	];
	if (r) parts.push(table('最近一次阶跃响应',['状态','最低 V','最高 V','过冲 V','跌落 V','恢复 µs','稳态误差 V','最大采样间隔 µs'],
		[[r.state === 'in-band' ? '已进入容差带' : r.state === 'unsettled' ? '未回稳' : r.reason ?? '无法判断',
			r.min,r.max,r.overshoot,r.sag,r.recoveryUs,r.steadyError,r.maxGapUs]]));
	if (pid) parts.push(table('固件调参',['主控','Kp','Ki','Kd','目标 V','反馈 V','占空比 %','限幅','周期 µs','请求','确认'],
		[[s.mcu,pid.kp,pid.ki,pid.kd,pid.target,pid.feedback,pid.duty,pid.saturated == null ? null : pid.saturated ? '是' : '否',pid.periodUs,pid.seq,pid.ack]]));
	if (pwm) parts.push(table('PWM 与负载',['周期数','频率 Hz','占空比 %','平均 mA','峰值 mA','末次边沿 µs'],
		[[pwm.cycles,pwm.hz,pwm.duty,pwm.meanMa,pwm.peakMa,pwm.lastEdgeUs]]));
	if (theory) parts.push(table('NE555 理论估算',['位号','RA Ω','RB Ω','电容 F','频率 Hz','占空比 %'],
		[[theory.ref,theory.ra,theory.rb,theory.farads,theory.hz,theory.duty]]));
	if (plant) parts.push(table('实验对象',['模型','传感器','读数','单位','占空比 %','模型电流 mA','状态'],
		[[s.plantConfig?.kind,s.sensor,plant.value,plant.unit,100*plant.duty,plant.ma,
			[plant.stalled && '堵转',plant.floating && '悬空',plant.saturated && '饱和'].filter(Boolean).join(' · ') || '—']]),
		s.plantConfig ? '<p>模型参数　' + safe(JSON.stringify(s.plantConfig)) + '</p>' : '');
	const model = s.plantResponse;
	if (model && plant) parts.push(table('实验对象响应',['单位','目标','容差 ±','过冲','跌落','恢复 µs','稳态误差'],
		[[plant.unit,s.plantConfig?.target,s.plantConfig?.band,model.overshoot,model.sag,model.recoveryUs,model.steadyError]]));
	if (bus) parts.push(table('通信统计',['协议','帧数','异常','空闲 µs','波特率','模式','片选','超时设置 µs'],
		[[bus.protocol,bus.count,bus.errors,bus.idleUs,bus.protocol === 'uart' ? o.baud : null,bus.protocol === 'spi' ? o.mode : null,o.cs,o.timeoutUs]]),
		table('最近通信帧',['开始 µs','结束 µs','标签','数据','检查'],bus.frames.map(f => [f.us,f.endUs,f.label,f.data,f.check])));
	parts.push(
		table('事件',['时刻 µs','位号','内容'],s.events.map(e => [e.us,e.ref,e.message])),
		table('扫描结果',['位号','参数','设定值','开始 µs','结束 µs','电压 V','最小 V','最大 V','电流 mA','频率 Hz','占空比 %','状态'],
			s.sweep.map(a => [a.ref,a.name,a.value,a.startUs,a.endUs,a.v,a.min,a.max,a.ma,a.hz,a.duty,a.status])),
		table('节点快照',['网络','电压 V'],(s.nodes ?? []).map(n => [n.net,n.v])),
		table('支路快照',['位号','路径','压降 V','电流 mA','功率 mW','温度 °C','损耗 W','状态'],
			(s.branches ?? []).map(b => [b.ref,b.path,b.drop,b.ma,b.mw,b.temperatureC,b.watts,b.status])),
		table('固件',['位号','型号标识','文件'],s.firmware.map(f => [f.ref,f.profile,f.name])),
		table('器件与当前设置',['位号','模型','电阻 Ω','电容 F','电感 H','开关','供电参数'],
			s.parts.map(p => [p.ref,p.profile,p.ohms,p.farads,p.henries,p.closed === undefined ? null : p.closed ? '闭合' : '断开',
				p.power ? JSON.stringify(p.power) : null])),
		'</section>');
	return parts.join('');
}

function comparison(r: AnalysisReport) {
	const changes = variedGains(r);
	const header = ['运行','信号',...changes.map(k => gainLabels[k]),'测点最低 V','测点最高 V','末次恢复 µs','稳态误差 V'];
	const row = (title:string, data:AnalysisSeries): Cell[] => {
		const values = data.points.map(p=>p.v).filter(finite);
		const { pid,response,options } = data.summary;
		return [title,options.net,...changes.map(k => pid?.[k]),values.length ? Math.min(...values) : null,values.length ? Math.max(...values) : null,
			response?.recoveryUs,response?.steadyError];
	};
	if (!r.baseline) return '';
	return table('保留窗口对比',header,[row('本次',r),row('基线',r.baseline)]);
}

function html(r: AnalysisReport) {
	return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Prelude 仿真报告 · ${safe(r.summary.options.net)}</title><style>
body{margin:auto;padding:4vw;max-width:1050px;color:#152b3a;background:#f6f8fa;font:15px/1.55 system-ui,sans-serif;overflow-wrap:anywhere}
header{color:#007a65;font-weight:700}h1{margin:.15em 0}h3{font-size:1rem;margin:24px 0 8px}p{color:#425970;margin:.5em 0}
section,figure{margin:20px 0;background:white;border:1px solid #dce6ed;border-radius:16px;padding:2vw}figure,tr,h3{break-inside:avoid}h2,h3{break-after:avoid}
figcaption{display:flex;gap:18px;flex-wrap:wrap}svg{width:100%;font:13px system-ui;fill:#425970}span{font-weight:600}
.scroll{overflow:auto}table{width:100%;border-collapse:collapse;font-size:14px;font-variant-numeric:tabular-nums}td,th{padding:8px;text-align:left;border-bottom:1px solid #e1e8ef;min-width:65px}
th{background:#eff5f7}tr:nth-child(even){background:#f8fafb}.alert{border-left:3px solid #be721e;padding:6px 12px;background:#fff6e5;color:#874f10}
@media print{body{background:white;padding:0}.scroll{overflow:visible}td,th{min-width:0;padding:3px;font-size:10px}}
</style><body><header>PRELUDE</header><h1>原理图仿真报告</h1>
<p>曲线以仿真时刻对齐。${r.summary.sweep.length ? '竖虚线标出本次扫描的切换时刻。' : ''}${r.baseline ? '请核对两组接线、参考地与测试条件。' : ''}空缺表示无有效读数。采样间隔过大会遗漏峰值和开关纹波。</p>
${comparison(r)}${plots(r)}${details(r.summary,'本次')}${r.baseline ? details(r.baseline.summary,'基线') : ''}
<footer>本报告基于仿真模型和固件观测，实物性能请另行验证。</footer></body></html>`;
}

export function exportReport(report: AnalysisReport, format: Format) {
	if (format === 'json') return {format,content:JSON.stringify(report)};
	if (format === 'csv') return {format,content:csv(report)};
	if (format === 'html') return {format,content:html(report)};
	throw Error('仅支持 HTML、CSV、JSON 导出');
}
