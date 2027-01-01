import type { Board, Point } from './board.ts';
import type { MarkerGroups } from './current-markers.ts';
import { screenAreas } from './display-layout.ts';
import type { LawLayer } from './law-markers.ts';
import { digits, number, unit } from './marker-text.ts';
import { wireSegments } from './probe-point.ts';
import type { Simulation } from './session.ts';
import type { Flow } from './wire-flow.ts';

type Labels = { voltage:boolean; current:boolean };
const config = 'prelude.wireLabels.v1';
let saved: Labels | undefined;
export function labelSettings(): Readonly<Labels> {
	if (!saved) {
		let flags = 0;
		try { flags = Number(eda.sys_Storage?.getExtensionUserConfig(config)); } catch { /* Session only. */ }
		saved = {voltage:!!(flags & 1),current:!!(flags & 2)};
	}
	return saved;
}

export async function toggleLabels(command:'toggleCurrentLabels'|'toggleVoltageLabels') {
	const which = command === 'toggleCurrentLabels' ? 'current' : 'voltage';
	const previous = labelSettings();
	const next = saved = {...previous,[which]:!previous[which]};
	const flags = Number(next.voltage) + 2 * Number(next.current);
	let persisted = false;
	try {
		const storage = eda.sys_Storage;
		persisted = !!await storage?.setExtensionUserConfig(config,flags) && storage.getExtensionUserConfig(config) === flags;
	} catch { /* The current session still has both toggles. */ }
	const name = which === 'current' ? '线段平均电流' : '对地电压';
	eda.sys_Message.showToastMessage(name+'标注已'+(next[which]?'开启':'关闭')+(persisted?'':'（本次会话）'),undefined,2);
}

export const readingColors = {voltage:'#2465cf',current:'#00866e'};
const line = 'line' as EDMT_IndicatorMarkerType;
type Span = {a:Point;b:Point;net:string};
const key = ({a,b,net}:Span) => a.x>b.x || (a.x===b.x && a.y>b.y)
	? JSON.stringify([net,b.x,b.y,a.x,a.y]) : JSON.stringify([net,a.x,a.y,b.x,b.y]);
const layouts = new WeakMap<Board,ReturnType<typeof geometry>>();

function geometry(board:Board) {
	const lines=[...wireSegments(board).values()];
	const spans=lines.map(s=>({...s,key:key(s),length:Math.hypot(s.b.x-s.a.x,s.b.y-s.a.y)}))
		.sort((a,b)=>b.length-a.length);
	// A symbol's origin may be well outside its glass. Include detached
	// readouts and pin extents, including parts excluded from the solver.
	const occupied=screenAreas(board);
	// Pro's standard A4 bottom-right table is 700 × 180 with a 10-unit
	// inset. The SDK exposes the frame, not the table's own bounding box.
	const frame=board.titleBlock;
	if (frame?.position===3 && [frame.x,frame.y,frame.width,frame.height].every(Number.isFinite)
		&& frame.width>0 && frame.height>0) {
		const right=frame.x+frame.width;
		occupied.push({
			left:Math.max(frame.x,right-720), right,
			bottom:frame.y, top:frame.y+Math.min(200,frame.height),
		});
	}
	// Scope and analyzer symbols are read separately from electrical parts.
	for (const p of board.instrumentOrigins??[])
		occupied.push({left:p.x-72,right:p.x+72,bottom:p.y-64,top:p.y+64});
	for (const part of [...board.parts,...(board.omitted??[])]) {
		if (!Number.isFinite(part.x)||!Number.isFinite(part.y)) continue;
		const pins=part.pins.filter(p=>Number.isFinite(p.x)&&Number.isFinite(p.y));
		const xs=pins.map(p=>p.x), ys=pins.map(p=>p.y);
		const pad=pins.length>2?32:16;
		const halfWidth=pins.length>2?42:26;
		occupied.push({
			left:Math.min(part.x-halfWidth,...xs), right:Math.max(part.x+halfWidth,...xs),
			bottom:Math.min(part.y,...ys)-pad, top:Math.max(part.y,...ys)+pad,
		});
	}
	for (const {supply:p} of board.wires) {
		if (p) occupied.push({left:p.x-18,right:p.x+18,bottom:p.y-18,top:p.y+18});
	}
	// Each label needs a clear patch next to its own segment. Cache positions
	// only, so a switch, a reversed current or a new sample is never cached.
	const free=(x:number,y:number)=>!occupied.some(p=>p.right>x-46&&p.left<x+46&&p.top>y-10&&p.bottom<y+10)
		&&!lines.some(({a,b})=>Math.max(a.x,b.x)>x-46 && Math.min(a.x,b.x)<x+46
			&& Math.max(a.y,b.y)>y-10 && Math.min(a.y,b.y)<y+10);
	return spans.map(s=>{
		const wide=Math.abs(s.b.x-s.a.x)>=Math.abs(s.b.y-s.a.y);
		const choices:Point[]=[];
		for(const sign of [1,-1]) {
			for (const t of s.length>=150?[0.5,0.3,0.7]:[0.5]) {
				const x=s.a.x+t*(s.b.x-s.a.x)+(wide?0:sign*54);
				const y=s.a.y+t*(s.b.y-s.a.y)+(wide?sign*30:0);
				if (free(x,y)) { choices.push({x,y}); break; }
			}
		}
		return {...s,wide,choices};
	});
}

type Measure = 'voltage' | 'current';
export function wireLabels(sim:Simulation, flows:Flow[], groups:MarkerGroups, options:Readonly<Labels>, layer?:LawLayer) {
	if (!options.voltage && !options.current) return '';
	const {board,engine}=sim;
	if (!engine || !('readVoltage' in engine)) return '';
	let spans=layouts.get(board);
	if (!spans) { spans=geometry(board); layouts.set(board,spans); }
	const byWire = new Map(flows.map(f=>[key(f),f]));
	const voltages = new Map<string,number|null>();
	const shown = new Set<string>();
	const boxes:Point[]=[];
	const signature:unknown[]=[];
	const mark=(type:Measure,a:number,b:number,c:number,d:number)=>{
		const color=readingColors[type];
		if (!groups.has(color)) groups.set(color,[]);
		groups.get(color)!.push({type:line,startX:a,startY:b,endX:c,endY:d});
	};
	// One voltage per net. Current belongs to a physical segment, never to a
	// net name. Keep the selected law's signed readings clear of the averages.
	for (const type of ['voltage','current'] as const) {
		if (!options[type]) continue;
		for (const s of spans) {
			if (boxes.length>=32 || (type==='voltage' && shown.size>=16)) break;
			const {net,a,b,wide,length,choices}=s;
			if (!choices.length || length<(wide?55:29)) continue;
			const amps=type==='current';
			const flow=byWire.get(s.key);
			if (flow?.alarm || (amps ? !flow || layer?.nets.has(net) : shown.has(net))) continue;
			if (!voltages.has(net)) {
				try { voltages.set(net,engine.readVoltage(net,'GND')); }
				catch { voltages.set(net,null); }
			}
			const v=voltages.get(net);
			if (v==null || !Number.isFinite(v)) continue;
			const value=amps?Math.abs(flow!.ma):v;
			if (!Number.isFinite(value)) continue;
			const text=number(value).replace(/^\+/,'');
			if(text==='--') continue;
			const alternate=amps || layer?.nets.has(net);
			const position=(alternate?[...choices].reverse():choices).find(p=>
				!boxes.some(q=>Math.abs(p.x-q.x)<92&&Math.abs(p.y-q.y)<21)
				&&!layer?.labels?.some(q=>Math.abs(p.x-q.x)<102&&Math.abs(p.y-q.y)<24));
			if(!position) continue;
			const {x,y}=position;
			const offset=x-46-(72-text.length*9)/2+10;
			const write=(i:number,j:number,k:number,l:number)=>mark(type,offset+i,y-6+j,offset+k,y-6+l);
			digits(text,0,write);
			unit(amps,write);
			boxes.push(position);
			if (!amps) shown.add(net);
			const direction=amps?Math.sign(flow!.ma):0;
			if(direction) {
				const u=(flow!.b.x-flow!.a.x)*direction/length, w=(flow!.b.y-flow!.a.y)*direction/length;
				const tx=(a.x+b.x)/2+4*u, ty=(a.y+b.y)/2+4*w;
				for(const sign of [-1,1]) mark(type,tx,ty,tx-8*u+5*w*sign,ty-8*w-5*u*sign);
			}
			signature.push(type,s.key,text,x,y,direction);
		}
	}
	return signature.length?JSON.stringify(signature):'';
}
