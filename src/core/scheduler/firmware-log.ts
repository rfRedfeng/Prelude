// One console per boot. Keep ESP-IDF text independently so a printf loop
// cannot push startup diagnostics out of the structured log.
export class FirmwareLog {
	raw = '';
	lines: string[] = [];
	dropped = 0;
	rawDropped = 0;
	private pending = '';
	private truncated = false;

	append(chunk: string) {
		if (!chunk)
			return;
		this.rawDropped += Math.max(0, this.raw.length + chunk.length - 65536);
		this.raw = (this.raw + chunk).slice(-65536);
		const pieces = chunk.split('\n');
		for (const [index, part] of pieces.entries()) {
			this.pending += part;
			if (this.pending.length > 4096) {
				this.pending = this.pending.slice(0, 4096);
				this.truncated = true;
			}
			if (index < pieces.length - 1)
				this.flush();
		}
	}

	flush() {
		// eslint-disable-next-line no-control-regex -- ESP-IDF may emit ANSI color escapes
		const text = this.pending.replace(/\u001B\[[0-9;]*m/gu, '').replace(/\r/g, '').trimStart();
		// Preserve the firmware's own timestamp and tag. Plain prints remain
		// in raw output and never acquire a synthetic severity.
		if (/^[EWIDV]\s+\([^)]+\)\s[^:]+:/.test(text)) {
			this.lines.push(text + (this.truncated ? '…' : ''));
			if (this.lines.length > 512) {
				this.lines.shift();
				this.dropped++;
			}
		}
		this.pending = '';
		this.truncated = false;
	}

	snapshot() {
		return { lines: this.lines, dropped: this.dropped };
	}
}

export class FirmwareStopped extends Error {}
