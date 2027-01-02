import { pidFields } from '../../pid-profile.ts';
import type { PidStatus } from '../../port.ts';

// Prelude-only mailbox, deliberately outside the simulated STM32 peripheral
// set. No guest RAM writes, no MMIO probe, no polling from the simulator.
export const PID_BASE = 0x50fff000;
export const PID_OPEN = 0x50494431; // PID1
const keys = pidFields.map(f => f.key);
const unit = pidFields.map(f => f.scale);
const maximum = pidFields.map(f => f.max);
const minimum = pidFields.map(f => f.min);

function encode(i: number, value: unknown) {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum[i] || value > maximum[i])
		throw Error('PID 参数 ' + keys[i] + ' 应在 ' + minimum[i] + '～' + maximum[i] + ' 之间');
	return Math.round(value * unit[i]);
}

export class PidMailbox {
	private applied: number[] = [];
	private pending?: number[];
	private periodUs = 0;
	private ack = 0;
	private seq = 0;
	private sample?: number;
	private published?: number;

	status(): PidStatus | undefined {
		if (this.published === undefined) return;
		return {
			ready: 1, kp: this.applied[0] / unit[0], ki: this.applied[1] / unit[1],
			kd: this.applied[2] / unit[2], target: this.applied[3] / unit[3],
			seq: this.seq, ack: this.ack, periodUs: this.periodUs,
			feedback: (this.published & 0xffff) / 1000, duty: ((this.published >>> 16) & 0x3fff) / 100,
			...(this.published & 0x40000000 ? { saturated: !!(this.published & 0x80000000) } : {}),
		};
	}

	request(value: unknown) {
		if (this.published === undefined) throw Error('固件尚未登记 PID 调参接口');
		if (this.pending) throw Error('等待固件确认上一组 PID 参数');
		let row;
		try {
			if (typeof value !== 'string' || value.length > 256) throw Error();
			row = JSON.parse(value);
			if (!row || typeof row !== 'object' || Object.keys(row).length !== keys.length) throw Error();
		}
		catch { throw Error('PID 需要一组 kp、ki、kd、target 参数'); }
		this.pending = keys.map((key, i) => encode(i, row[key]));
		this.seq = ((this.seq + 1) >>> 0) || 1;
	}

	read(offset: number) {
		if (offset === 4) return this.seq;
		const index = offset / 4 - 2;
		if (index >= 0 && index < keys.length) return (this.pending ?? this.applied)[index] ?? 0;
		throw Error('PID 虚拟接口读取无效');
	}

	write(offset: number, value: number) {
		const index = offset / 4 - 2;
		if (this.published === undefined && index >= 0 && index < keys.length)
			this.applied[index] = encode(index, value / unit[index]);
		else if (this.published === undefined && offset === 24 && value > 0 && value <= 1_000_000)
			this.periodUs = value;
		else if (offset === 28 && ((value >>> 16) & 0x3fff) <= 10000 && (value >>> 30) !== 2)
			this.sample = value;
		else if (offset === 32 && this.sample !== undefined && (value === this.ack || value === this.seq)) {
			if (this.published === undefined && (!this.periodUs || keys.some((_, i) => this.applied[i] === undefined))) throw Error('PID 固件未登记初始参数');
			// An interrupt can finish its previous sample while a new request
			// arrives. Only a matching firmware ACK commits the new coefficients.
			if (this.pending && value === this.seq) {
				this.applied = this.pending;
				this.pending = undefined;
				this.ack = value;
			}
			this.published = this.sample;
			this.sample = undefined;
		}
		else throw Error('PID 虚拟接口写入或确认序号无效');
	}
}
