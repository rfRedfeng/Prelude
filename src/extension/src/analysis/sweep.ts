import { contacts, isSource, powerSettings } from '../../../core/devices/power.ts';
import type { Simulation } from '../session.ts';
import { type Acquisition, byRef, now, wire } from './acquisition.ts';

export interface SweepPort {
	active: () => Promise<boolean>;
	input: (ref:string, name:string, value:number) => Promise<unknown>;
	advance: (us:number) => Promise<unknown>;
}

function plan(sim: Simulation, params: Record<string,unknown>) {
	const { ref,name,values,dwellUs } = params;
	if (typeof ref !== 'string' || typeof name !== 'string' || !Array.isArray(values) || !values.length || values.length > 32
		|| typeof dwellUs !== 'number' || !Number.isSafeInteger(dwellUs) || dwellUs < 1 || dwellUs > 250000 || dwellUs * values.length > 1e6)
		throw Error('扫描需要 1～32 档，每档 1～250000 整数微秒，总计不超过一秒');
	const part = byRef(sim.board,ref);
	const e = wire(sim);
	for (const value of values) {
		if (!Number.isFinite(value)) throw Error('请给出有效的扫描值');
		if (name === 'closed' && contacts(sim.board).includes(part) && [0,1].includes(value)) continue;
		if (name === 'ohms' && part.ohms && value >= 1 && value <= 1e8) continue;
		if (name === 'farads' && part.farads && value >= 1e-12 && value <= .01) continue;
		if (part.power && ((isSource(part) && name === 'volts') || (part.model === 'ELOAD' && name === 'value'))) {
			if (!sim.closed.has(part.uid)) throw Error(ref + ' 已断开，请先接通再扫描');
			powerSettings(part.profile, { ...(e.power(part.uid) ?? part.power), [name]: value });
			continue;
		}
		throw Error(ref + ' 的扫描参数或范围不正确');
	}
	return { ref, name, values, dwellUs, part };
}

// A scan intentionally leaves the last value and accumulated physical state.
// Do not reboot on a fault or silently erase an overload latch.
export async function scan(sim:Simulation, acq:Acquisition, request:Record<string,unknown>, port:SweepPort) {
	if (!sim.analysisSample) throw Error('请开启瞬态、PWM 或其他连续采样模块');
	const { ref, name, values, dwellUs, part } = plan(sim,request);
	const selected = new Set([part.uid]);
	const rows = [];
	for (const value of values) {
		if (!await port.active()) throw Error('图页或会话已变化，已中止扫描');
		const startUs = now(sim);
		await port.input(ref, name, value);
		acq.capture.mark(startUs, name + ' = ' + value, ref, true);
		acq.capture.beginScanWindow();
		let extrema;
		try {
			acq.capture.push(startUs,true);
			await port.advance(dwellUs);
			if (!await port.active() || !sim.analysisSample) throw Error('图页或采集会话已变化，扫描中断');
			acq.capture.push(now(sim),true);
		}
		finally { extrema = acq.capture.endScanWindow(); }
		const endUs = now(sim);
		const { latest,pwm } = acq.capture.summary();
		const row = { ref, name, value, startUs, endUs, v:latest?.v ?? null, ma:latest?.ma,
			...extrema,
			hz:pwm?.hz, duty:pwm?.duty, status:wire(sim).measurements(selected)[0]?.status };
		rows.push(row);
		acq.sweep.push(row);
		if (acq.sweep.length > 128) acq.sweep.shift();
	}
	return rows;
}
