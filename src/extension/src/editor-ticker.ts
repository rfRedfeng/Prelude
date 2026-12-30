// The timer only requests work. Virtual time comes exclusively from the
// simulated processors. Dropped or late callbacks never catch up wall time.
export class EditorTicker {
	private readonly id: string;
	private readonly work: (valid: () => boolean) => Promise<void>;
	private generation = 0;
	private timer?: ReturnType<typeof setTimeout>;
	private interval = false;
	private busy = false;
	private period = 0;
	private lastProgress = 0;

	constructor(id: string, work: (valid: () => boolean) => Promise<void>) {
		this.id = id;
		this.work = work;
	}

	get stalled() {
		return this.period === 20 && Date.now() - this.lastProgress >= 3000;
	}

	progress() {
		this.lastProgress = Date.now();
	}

	update(period: number) {
		if (this.period === period)
			return;
		this.cancel();
		this.period = period;
		this.progress();
		const generation = this.generation;
		const valid = () => this.generation === generation;
		const wake = async () => {
			if (!valid())
				return;
			try {
				// The SDK can issue the next callback before the previous
				// drawing update completes. Keep at most one queued request.
				if (!this.busy) {
					this.busy = true;
					try {
						await this.work(valid);
					}
					finally {
						this.busy = false;
					}
				}
			}
			finally {
				if (valid() && !this.interval)
					this.timer = setTimeout(wake, period);
			}
		};
		if (period === 20 && typeof eda.sys_Timer?.setIntervalTimer === 'function' && typeof eda.sys_Timer.clearIntervalTimer === 'function') {
			try {
				this.interval = eda.sys_Timer.setIntervalTimer(this.id, period, () => this.interval && wake()) === true;
			}
			catch { /* An older client may only expose the JS timer. */ }
		}
		if (!this.interval)
			this.timer = setTimeout(wake, period);
	}

	cancel() {
		this.generation++;
		this.period = 0;
		if (this.timer !== undefined)
			clearTimeout(this.timer);
		this.timer = undefined;
		if (this.interval) {
			this.interval = false;
			try {
				eda.sys_Timer.clearIntervalTimer(this.id);
			}
			catch { /* A destroyed host context cannot tick this generation. */ }
		}
	}
}
