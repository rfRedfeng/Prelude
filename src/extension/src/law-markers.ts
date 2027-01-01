import type { Board, Point } from './board.ts';
import type { LawData } from './circuit-laws.ts';
import type { MarkerGroups } from './current-markers.ts';
import { digits, number, unit } from './marker-text.ts';
import type { thevenin } from './thevenin.ts';
import { WireFlow } from './wire-flow.ts';

export type Focus = { mode:'kcl'|'kvl'|'thevenin'; target:string; enabled:boolean };
export type LawLayer = { key:string; groups:MarkerGroups; nets:ReadonlySet<string>; labels?:readonly Point[] };
export const tones = { blue:'#1789ec', orange:'#ed7314', gray:'#8391a5' };
const tint = (n:number|null) => n === null || !Number.isFinite(n) || Math.abs(n)<1e-6
	? tones.gray : n<0 ? tones.blue : tones.orange;
type Vertex = WireFlow['groups'][number]['nodes'][number];
type Path = Vertex[];
type Segment = [Point,Point];
const line = 'line' as EDMT_IndicatorMarkerType;
const distance = (a:Point,b:Point) => Math.hypot(b.x-a.x,b.y-a.y);

// Reuse the physical splits and pin anchors used by the current animation.
// Do not join separate islands by label or route through an ambiguous mesh.
class Drawing {
	readonly graph:WireFlow;
	readonly points=new Map<number,Vertex>();
	readonly neighbors=new Map<Vertex,Vertex[]>();
	readonly pads=new Map<string,Vertex[]>();
	readonly terminals=new Set<Vertex>();
	readonly net=new Map<Vertex,string>();
	constructor(board:Board) {
		this.graph=new WireFlow(board);
		for(const {net,nodes,steps} of this.graph.groups) {
			for(const p of nodes) {
				this.net.set(p,net);
				this.points.set(p.id,p);
				this.neighbors.set(p,[]);
				if(p.supply) {
					if(!this.pads.has(net)) this.pads.set(net,[]);
					this.pads.get(net)!.push(p);
				}
			}
			for(const {a,b} of steps) {
				this.neighbors.get(a)!.push(b);
				this.neighbors.get(b)!.push(a);
			}
		}
		for(const pins of this.graph.pins.values()) for(const id of pins.values()) {
			const p=this.points.get(id);
			if(p) this.terminals.add(p);
		}
	}
	pin(uid:string,pin:number) {
		const id=this.graph.pins.get(uid)?.get(pin);
		return id===undefined ? undefined : this.points.get(id);
	}
	// A leg ends at a junction, a pad, another terminal or the remaining mesh.
	leg(start:Vertex):Path {
		const points=[start];
		for(let p=start;;) {
			const next=this.neighbors.get(p)!;
			if(p.supply || p.links.size || (p===start ? next.length!==1 : next.length!==2 || this.terminals.has(p))) break;
			p=next.find(n=>n!==points.at(-2))!;
			points.push(p);
		}
		return points;
	}
	path(start:Vertex,end:Vertex):Path {
		if(this.net.get(start)!==this.net.get(end)) return [];
		const parents=new Map<Vertex,Vertex|undefined>([[start,undefined]]);
		for(const p of parents.keys()) {
			if(p===end) {
				const path:Path=[];
				for(let v:Vertex|undefined=end;v;v=parents.get(v)) path.push(v);
				return path.reverse();
			}
			for(const q of this.neighbors.get(p)!) if(!parents.has(q)) parents.set(q,p);
		}
		return [];
	}
}

const drawings=new WeakMap<Board,Drawing>();
function drawing(board:Board) {
	let d=drawings.get(board);
	if(!d) { d=new Drawing(board); drawings.set(board,d); }
	return d;
}

class Ink {
	readonly groups:MarkerGroups=new Map();
	readonly labels:Point[]=[];
	count=0;
	limited=false;
	mark(color:string,shape:IDMT_IndicatorMarkerShape) {
		if(this.count>=1700) { this.limited=true; return; }
		if(!this.groups.has(color)) this.groups.set(color,[]);
		this.groups.get(color)!.push(shape);
		this.count++;
	}
	line(color:string,a:Point,b:Point) {
		this.mark(color,{type:line,startX:a.x,startY:a.y,endX:b.x,endY:b.y});
	}
	ring(color:string,p:Point,r=6) {
		this.mark(color,{type:'circle' as EDMT_IndicatorMarkerType,x:p.x,y:p.y,r});
	}
	// Arrowheads follow the actual wire vector, including negative slopes.
	route(path:Point[],color:string,arrow=true) {
		let best:Segment|undefined;
		for(let i=1;i<path.length;i++) {
			const a=path[i-1],b=path[i],size=distance(a,b);
			if(!size) continue;
			this.line(color,a,b);
			if(!best||size>distance(...best)) best=[a,b];
			if(!arrow||size<17) continue;
			const u=(b.x-a.x)/size,v=(b.y-a.y)/size;
			const r=Math.min(9,size/4);
			const tip={x:(a.x+b.x)/2+u*r/2,y:(a.y+b.y)/2+v*r/2};
			for(const s of [-1,1]) this.line(color,tip,{x:tip.x-u*r+s*v*r*.65,y:tip.y-v*r-s*u*r*.65});
		}
		return best;
	}
	// Limit labels to sparse, straight spans. Always retain the panel values.
	label(span:Segment|undefined,color:string,n:number|null,amps:boolean) {
		if(!span || this.labels.length>=10 || this.count>1620 || n===null || !Number.isFinite(n)) return;
		const [a,b]=span;
		const vertical=a.x===b.x;
		if((!vertical&&a.y!==b.y) || distance(a,b)<(vertical?64:87)) return;
		const center={x:(a.x+b.x)/2+(vertical?52:0),y:(a.y+b.y)/2+(vertical?0:27)};
		if(this.labels.some(p=>Math.abs(p.x-center.x)<100&&Math.abs(p.y-center.y)<30)) return;
		this.labels.push(center);
		const x=center.x-49,y=center.y-6;
		const write=(u:number,v:number,w:number,z:number)=>this.line(color,{x:x+u,y:y+v},{x:x+w,y:y+z});
		const text=number(n);
		if(text.length>8) return;
		digits(text,0,write);
		unit(amps,write);
	}
	port(p:Point,first:boolean) {
		this.ring(tones.orange,p,7);
		const write=(a:number,b:number,c:number,d:number)=>this.line(tones.orange,
			{x:p.x+12+a,y:p.y-6+b},{x:p.x+12+c,y:p.y-6+d});
		if(first) { write(0,0,4,12);write(4,12,8,0);write(2,5,6,5); }
		else {write(0,0,0,12);for(const y of [0,6,12])write(0,y,6,y);write(6,0,8,3);write(8,3,6,6);write(6,6,8,9);write(8,9,6,12);}
	}
}

function currents(d:Drawing,ink:Ink,node:LawData['kcl'][number]) {
	const pins=new Map<Vertex,number|null>();
	let missing=0;
	for(const {ends,sign,ma} of node.terms) {
		const p=ends&&d.pin(ends.uid,sign===1?ends.a:ends.b);
		if(!p || d.net.get(p)!==node.net) { missing++; continue; }
		const prev=pins.get(p);
		pins.set(p,ma===null || prev===null ? null : (prev??0)+sign*ma);
	}
	const junctions=new Set<Vertex>();
	for(const [pin,ma] of pins) {
		const path=d.leg(pin);
		const end=path.at(-1)!;
		const color=tint(ma);
		ink.ring(color,pin,4);
		if(path.length===1) { missing++; continue; }
		const points:Point[]=[...path];
		// A direct wire connects two measured pins with opposite KCL signs.
		// Split its display at the middle rather than painting twice over it.
		if(pins.has(end)) {
			const length=path.slice(1).reduce((sum,p,i)=>sum+distance(path[i],p),0);
			let left=length/2;
			for(let i=1;i<path.length;i++) {
				const a=path[i-1],b=path[i],len=distance(a,b);
				if(left<=len) {
					points.splice(i,points.length-i,{x:a.x+(b.x-a.x)*left/len,y:a.y+(b.y-a.y)*left/len});
					break;
				}
				left-=len;
			}
		}
		else if(d.neighbors.get(end)!.length>=3) junctions.add(end);
		if(ma!==null&&ma>0) points.reverse();
		ink.label(ink.route(points,color,color!==tones.gray),color,ma,true);
	}
	for(const p of junctions) ink.ring(tones.gray,p,6);
	return missing ? '部分端点无唯一可绘支线，仅标示可定位的支路。' : '';
}

function voltageLoop(d:Drawing,ink:Ink,loop:LawData['kvl'][number]) {
	let missing=0;
	const steps=loop.terms.map(t=>{
		const {ends,sign}=t;
		const endpoint=(forward:boolean,net:string)=>{
			if(ends) return d.pin(ends.uid,forward?ends.a:ends.b);
			const pads=d.pads.get(net);
			return pads?.length===1?pads[0]:undefined;
		};
		const from=sign===1?t.from:t.to,to=sign===1?t.to:t.from;
		const a=endpoint(sign===1,from),b=endpoint(sign!==1,to);
		return {a:a&&d.net.get(a)===from?a:undefined,b:b&&d.net.get(b)===to?b:undefined,
			drop:t.v===null?null:sign*t.v};
	});
	for(const [i,{a,b,drop}] of steps.entries()) {
		const next=steps[(i+1)%steps.length].a;
		const color=tint(drop);
		if(a) ink.ring(color,a,4);
		if(b) ink.ring(color,b,4);
		const path=b&&next?d.path(b,next):[];
		if(!path.length) { missing++; continue; }
		ink.label(ink.route(path,color),color,drop,false);
	}
	return missing?'部分回路经网络标签、电源或不唯一的路径连接，仅画可确定的导线。':'';
}

function port(d:Drawing,ink:Ink,uid:string,result:ReturnType<typeof thevenin>) {
	const refs=new Set(result.refs);
	const wires=new Set<Vertex>();
	for(const ref of refs) {
		for(const id of d.graph.pins.get(ref)?.values()??[]) {
			const p=d.points.get(id);
			if(p) { ink.ring(tones.blue,p,4); wires.add(p); }
		}
	}
	for(const p of wires) ink.route(d.leg(p),tones.blue,false);
	let missing=0;
	for(const [net,first] of [[result.from,true],[result.to,false]] as const) {
		const pin=[1,2].map(k=>d.pin(uid,k)).find(p=>p&&d.net.get(p)===net);
		if(!pin) { missing++; continue; }
		const path=d.leg(pin);
		const ma=result.actualMa;
		if(ma!==null&&(ma>0)===first) path.reverse();
		const span=ink.route(path,tones.orange,ma!==null && Math.abs(ma)>=1e-6);
		ink.port(pin,first);
		if(first) ink.label(span,tones.orange,ma,true);
	}
	return missing?'部分负载端点没有可绘导线。':'';
}

export function lawMarkers(board:Board,data:LawData,focus:Focus,result?:ReturnType<typeof thevenin>) {
	const ink=new Ink();
	const {target,mode}=focus;
	let note='';
	const nets=new Set<string>();
	if(focus.enabled) {
		const d=drawing(board);
		if(mode==='kcl') {
			const node=data.kcl.find(row=>row.net===target);
			if(node) { nets.add(node.net); note=currents(d,ink,node); }
		} else if(mode==='kvl') {
			const loop=data.kvl[Number(target)];
			if(loop) {
				for(const t of loop.terms) { nets.add(t.from); nets.add(t.to); }
				note=voltageLoop(d,ink,loop);
			}
		} else if(result?.ok) {
			const parts=new Set([...result.refs,target]);
			for(const p of board.parts) if(parts.has(p.uid)) for(const net of p.nets.slice(1)) nets.add(net);
			note=port(d,ink,target,result);
		}
		if(ink.limited) note='图上标记已达上限，请分段核对。';
		else if(!ink.count && !note && mode!=='thevenin') note='没有可定位的图上支路。';
	}
	const layer=ink.count?{key:JSON.stringify([[...nets],...ink.groups]),groups:ink.groups,nets,labels:ink.labels}:undefined;
	return {layer,note};
}
