import { analogModels } from '../../core/devices/analog-models.ts';
import { ownedRails } from '../../core/devices/power.ts';
import type { BranchReading } from '../../core/solver/solver.ts';
import type { Part } from './board.ts';
import type { Simulation } from './session.ts';

type Ends = { uid:string; a:number; b:number };
type Direction = { ends?:Ends; ref:string; from:string; to:string; sign:1|-1 };
type Current = Direction & { ma:number|null };
type Drop = Direction & { v:number|null };
type Node = { net:string; v:number|null; terms:Current[]; missing:string[]; residualMa:number|null };
type Loop = { terms:Drop[]; residualV:number|null };
type Branch = Omit<Current,'sign'> & { v:number|null };
export interface LawData { kcl:Node[]; kvl:Loop[]; branches:Branch[]; nets:string[]; notes:string[] }

const usable = (net:string) => !!net && !net.startsWith('\0');
const value = (n?:number|null) => typeof n === 'number' && Number.isFinite(n) ? n : null;
const sum = (terms:(number|null)[]) => terms.length && terms.every(n => n !== null)
	? value(terms.reduce((s,n) => s+n, 0)) : null;
const twoPins = new Set(['R','C','L','D','LED','INLET','RAIL','ELOAD','SW']);
// Only paths with an unambiguous terminal contract are included. In particular
// a GPIO current cannot be assumed to return through the device ground pin.
const paths = new Map<string,string[]>([
	['NE555',['VCC → CONT','CONT → GND','VCC → OUT','OUT → GND','DISCH → GND']],
	['OPAMP',['VCC → OUT','OUT → GND']],
	['BUCK',['VIN → GND','VIN → SW']], ['BOOST',['VIN → GND','SW → GND']],
	['HIGH',['VIN → SW','SW → VIN（体二极管）']], ['NMOS',['D → S','S → D（体二极管）']],
	['NPN',['B → E','C → E']], ['LDO',['IN → OUT','IN → GND']],
]);

// Insert each edge once. A chord plus the unique return path in the spanning
// forest gives one basic loop, including parallel branches. Keep every original
// branch orientation so the reader can reproduce the sign of each contribution.
function loops(edges:Drop[], notes:string[]) {
	const tree = new Map<string,Drop[]>();
	const loops:Loop[] = [];
	for (const edge of edges) {
		const {from,to} = edge;
		const seen = new Set([to]);
		const parent = new Map<string,Drop>();
		for (const net of seen) {
			if (seen.has(from)) break;
			for (const branch of tree.get(net) ?? []) {
				const next = branch.to === net ? branch.from : branch.to;
				if (!seen.has(next)) {
					parent.set(next,branch);
					seen.add(next);
				}
			}
		}
		if (!seen.has(from)) {
			for (const net of [from,to]) {
				if (!tree.has(net)) tree.set(net,[]);
				tree.get(net)!.push(edge);
			}
			continue;
		}
		if (loops.length === 128) { notes.push('仅列出前 128 条基本回路'); break; }
		const terms:Drop[] = [];
		for (let n=from; n!==to;) {
			const branch = parent.get(n)!;
			const forward = branch.to === n;
			terms.push({...branch,sign:forward ? 1 : -1});
			n = forward ? branch.from : branch.to;
		}
		terms.push(edge);
		terms.reverse();
		loops.push({terms,residualV:sum(terms.map(t => t.v === null ? null : t.sign*t.v))});
	}
	return loops;
}

export function circuitLaws(sim: Simulation, includeLoops = true): LawData {
	const { board, engine } = sim;
	const notes = [
		'采用同一时刻的瞬时值。',
		'缺测时不计算残差。回路核算仅检验读数自洽性。',
	];
	const voltage = (a:string,b:string) => engine && 'readVoltage' in engine ? value(engine.readVoltage(a,b)) : null;
	const supported = new Set(board.parts.filter(p => twoPins.has(p.model) || paths.has(p.model)).map(p => p.uid));
	const rows = new Map<string,BranchReading[]>();
	if (engine && 'measurements' in engine && supported.size) {
		for (const row of engine.measurements(supported)) {
			if (!rows.has(row.uid)) rows.set(row.uid,[]);
			rows.get(row.uid)!.push(row);
		}
	}
	const nodes = new Map<string,Node>(), edges:Drop[] = [], branches:Branch[] = [];
	function node(net:string) {
		if (!nodes.has(net)) nodes.set(net,{net,v:voltage(net,'GND'),terms:[],missing:[],residualMa:null});
		return nodes.get(net)!;
	}
	function missing(nets:string[],ref:string) {
		for (const net of new Set(nets.filter(usable))) {
			const list = node(net).missing;
			if (!list.includes(ref)) list.push(ref);
		}
	}
	function branch(ref:string,from:string,to:string,sample?:Pick<BranchReading,'drop'|'ma'>,ends?:Ends) {
		if (!usable(from) || !usable(to)) { missing([from,to],ref); return; }
		const v = sample ? value(sample.drop) : voltage(from,to);
		const ma = v === null ? null : value(sample?.ma);
		branches.push({ends,ref,from,to,v,ma});
		if (!sample) missing([from,to],ref);
		node(from).terms.push({ends,ref,from,to,ma,sign:1});
		node(to).terms.push({ends,ref,from,to,ma,sign:-1});
		if (includeLoops && from !== to) edges.push({ends,ref,from,to,v,sign:1});
	}
	const loads = new Map(sim.state.loads.map(r => [r.uid,r]));
	const nets = new Set<string>();
	for (const p of board.parts) {
		const {model,uid,ref,nets:n} = p;
		const readings = rows.get(uid) ?? [];
		if (model === 'NET') continue;
		if (model === 'R') {
			for (const net of n.slice(1).filter(usable)) nets.add(net);
			branch(ref,n[1],n[2],loads.get(uid),{uid,a:1,b:2});
		}
		else if (twoPins.has(model)) {
			const diode = model === 'LED' || model === 'D';
			const from = diode ? n[2] : n[1], to = diode ? n[1] : model === 'SW' ? n[3] : n[2];
			if (model === 'SW') {
				// The four-pad model contains two extra contact resistances.
				for (const i of [1,3]) if (n[i+1] && n[i] !== n[i+1]) branch(ref+' 内触点 '+i,n[i],n[i+1],undefined,{uid,a:i,b:i+1});
			}
			const sample = readings.length === 1 ? readings[0] : undefined;
			branch(ref,from,to,!sample && model === 'LED' && sim.state.currents.has(uid)
				? {drop:voltage(from,to),ma:sim.state.currents.get(uid)!} : sample,{uid,a:diode?2:1,b:diode?1:model==='SW'?3:2});
		}
		else {
			const roles = model === 'NPN' ? ['B','E','C'] :
				analogModels.find(m => m.id === p.profile || (m.model === model && model !== 'LDO'))?.roles;
			const expected = paths.get(model);
			if (!expected || !roles) { missing(n.slice(1),ref); continue; }
			for (const path of expected) {
				if (path === 'IN → GND' && p.profile === 'generic.ldo33') continue;
				const [a,b] = path.split('（')[0].split(' → ').map(role => roles.indexOf(role)+1);
				const candidates = readings.filter(r => r.path === path);
				branch(ref+' · '+path,n[a],n[b],candidates.length === 1 ? candidates[0] : undefined,{uid,a,b});
			}
		}
	}
	if (board.omitted?.length) notes.push('已忽略的 ' + board.omitted.length + ' 个器件按开路处理，不计入支路。');
	// The ideal fixed rails are boundary conditions. Their voltage closes
	// the loop, but their unmeasured current cannot be inferred by assuming KCL.
	const owned = ownedRails(board.parts);
	for (const net of ['3V3','5V']) {
		if (!nodes.has(net) || owned.has(net)) continue;
		branch('理想供电 '+net,net,'GND');
	}
	for (const n of nodes.values())
		if (!n.missing.length && n.v !== null) n.residualMa = sum(n.terms.map(t => t.ma === null ? null : t.sign*t.ma));
	return {kcl:[...nodes.values()],kvl:includeLoops ? loops(edges,notes) : [],branches,nets:[...nets].sort(),notes};
}

// Reduce the isolated, positive resistor graph by star-mesh elimination.
// This keeps all conductances nonnegative and introduces no numerical ground
// leakage, even when the selected terminals are on a floating island.
export function equivalentResistance(sim:Simulation,a:string,b:string):{ohms:number|null;note:string} {
	const note = '仅电阻子网，其他器件断开，0 Ω 跳线视为理想短接。';
	const fail = (reason:string) => ({ohms:null,note:note+reason});
	const loads = new Map(sim.state.loads.map(r => [r.uid,r.r]));
	const resistance = (p:Part) => loads.get(p.uid) ?? sim.electrical?.resistance.get(p.uid) ?? p.ohms;
	const parent = new Map<string,string>();
	function root(n:string) {
		while (parent.has(n)) n=parent.get(n)!;
		return n;
	}
	const valid = new Set<string>();
	const resistors = sim.board.parts.filter(p => p.model === 'R' && usable(p.nets[1]) && usable(p.nets[2]));
	for (const p of resistors) {
		const [,x,y] = p.nets;
		valid.add(x); valid.add(y);
		const r = resistance(p);
		if (r === undefined || !Number.isFinite(r) || r < 0) return fail(p.ref+' 阻值无效');
		if (!r && root(x)!==root(y)) parent.set(root(x),root(y));
	}
	if (!valid.has(a) || !valid.has(b)) return fail('请选择两个电阻网络节点');
	a=root(a); b=root(b);
	if (a===b) return {ohms:0,note};
	const links = new Map<string,Map<string,number>>();
	function link(u:string,v:string,g:number) {
		if (u===v) return;
		if (!links.has(u)) links.set(u,new Map());
		if (!links.has(v)) links.set(v,new Map());
		const total = (links.get(u)!.get(v) ?? 0)+g;
		links.get(u)!.set(v,total); links.get(v)!.set(u,total);
	}
	for (const p of resistors) {
		const r = resistance(p)!;
		if (r) link(root(p.nets[1]),root(p.nets[2]),1/r);
	}
	const connected = new Set([a]);
	for (const n of connected) for (const m of links.get(n)?.keys() ?? []) connected.add(m);
	if (!connected.has(b)) return fail('两点间开路');
	if (connected.size>130) return fail('电阻子网超过 130 个节点');
	for (const n of connected) {
		if (n===a || n===b) continue;
		const neighbors = [...links.get(n)!];
		const total = neighbors.reduce((s,[,g]) => s+g,0);
		for (const [i,[u,g]] of neighbors.entries()) {
			links.get(u)!.delete(n);
			for (const [v,h] of neighbors.slice(i+1)) link(u,v,g*h/total);
		}
	}
	const ohms = 1/links.get(a)!.get(b)!;
	return Number.isFinite(ohms) && ohms>0 ? {ohms,note} : fail('等效电阻超出计算范围');
}
