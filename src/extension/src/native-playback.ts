// Optional Windows client. A command in flight never starts a second clock.
// Only the EDA pull event commits a change to the controller.
export type RunAction = 'startPrelude' | 'pausePrelude' | 'resumePrelude' | 'stopPrelude';

export const events = {
	startPrelude: 'SESSION_START', pausePrelude: 'SESSION_PAUSE',
	resumePrelude: 'SESSION_RESUME', stopPrelude: 'SESSION_STOP',
} as const;
type Phase = 'running' | 'paused' | 'stopped';
type Work = { kind: string; id: number; time: number; claimed: boolean };

export class NativePlayback {
	private client = '';
	private expires = 0;
	private seq = 0;
	private work?: Work;
	private phase: Phase = 'stopped';
	private wanted?: Phase;
	private fault = '';

	private warn: (text: string) => void;
	private now: () => number;

	constructor(warn: (text: string) => void, now = () => Date.now()) {
		this.warn = warn;
		this.now = now;
	}

	get state() {
		if (this.client && (this.now() >= this.expires || (this.work && this.now() - this.work.time >= 5000)))
			this.end('Windows 联动超时，未重发。请检查原生播放栏和主控状态');
		return this.client ? this.work ? 'pending' : 'linked' : undefined;
	}

	private end(reason = '') {
		this.client = '';
		this.work = this.wanted = undefined;
		this.fault = reason;
		if (reason) this.warn(reason);
	}

	private plan() {
		if (this.work || !this.wanted) return;
		if (this.wanted === this.phase) {
			this.wanted = undefined;
			return;
		}
		// Never turn a stale pause or resume into a fresh start.
		const kind = this.wanted === 'stopped' ? events.stopPrelude
			: this.phase === 'stopped' ? events.startPrelude
				: this.wanted === 'paused' ? events.pausePrelude : events.resumePrelude;
		this.work = { kind, id: ++this.seq, time: this.now(), claimed: false };
	}

	request(action: RunAction) {
		if (!this.state) return false;
		if (action === 'startPrelude' && this.phase !== 'stopped') return true;
		if (action !== 'startPrelude' && this.phase === 'stopped' && !this.work) return true;
		if (this.work?.kind === events.stopPrelude || this.wanted === 'stopped') return true;
		if (this.work && !this.work.claimed && action === 'stopPrelude') {
			// A not-yet-issued start can be cancelled without touching the toolbar.
			this.work = undefined;
		}
		this.wanted = action === 'stopPrelude' ? 'stopped' : action === 'pausePrelude' ? 'paused' : 'running';
		this.plan();
		return true;
	}

	// Called after actual START/PAUSE/RESUME/STOP handling, never for state queries.
	observe(kind: string, phase: Phase) {
		if (!this.state || !Object.values<string>(events).includes(kind)) return;
		const expected = this.work?.kind === kind;
		this.phase = phase;
		this.work = undefined;
		if (kind === events.startPrelude && phase === 'stopped') {
			// The host started, but the firmware or live netlist failed validation.
			this.phase = 'running';
			this.wanted = 'stopped';
		}
		else if (!expected || kind === events.stopPrelude) this.wanted = undefined;
		this.plan();
	}

	poll(id: string, op: string, current: Phase, seq?: number) {
		if (!/^[a-f0-9]{32}$/.test(id)) throw Error('无效的联动标识');
		const active = this.state;
		if (op === 'attach') {
			if (active || current !== 'stopped') throw Error('已有联动或仿真在运行');
			this.client = id;
			this.phase = current;
			this.fault = '';
		}
		else if (!active || id !== this.client) throw Error(this.fault || '联动已解除，请重新连接');
		else if (op === 'detach') {
			this.end(this.work ? '联动已解除，请核对两端状态' : '');
			return { detached: true };
		}
		else if (op === 'claim') {
			if (!this.work || this.work.id !== seq) return { stale: true, seq: this.seq };
			if (this.work.claimed || this.now() - this.work.time > 2500)
				throw Error('联动动作已变化或过期，未执行');
			this.work.claimed = true;
		}
		else if (op !== 'poll') throw Error('未知联动请求');
		if (current === 'stopped' && this.phase !== 'stopped' && this.wanted !== 'stopped') {
			this.request('stopPrelude');
		}
		this.expires = this.now() + 6000;
		return { phase: this.phase, pending: !!this.work, seq: this.seq,
			action: this.work && (!this.work.claimed || op === 'claim') ? this.work.kind : undefined };
	}
}
