// One explicitly selected Web Serial port, one line and one outstanding request.
// Loading this script neither enumerates devices nor opens a port.
class PidSerial {
	constructor(onStatus = () => {}) {
		this.onStatus = onStatus;
		this.seq = 1 + Math.floor(Math.random() * 0x3fffffff);
	}

	get connected() { return !!this.link?.writer; }
	get pending() { return !!this.request; }

	status(state, message, values) {
		this.onStatus(values ? { state, message, values } : { state, message });
	}

	async connect(baud) {
		if (this.link || this.closing) throw Error('请先断开当前串口，等待释放后再选择');
		if (!Number.isInteger(baud) || baud < 300 || baud > 3000000) throw Error('波特率需为 300～3000000 的整数');
		const link = {};
		this.link = link;
		this.status('connecting', '请选择设备串口');
		try {
			// requestPort must stay on the user's click stack.
			const serial = globalThis.navigator?.serial;
			if (!serial?.requestPort) {
				link.unsupported = true;
				throw Error('Web Serial');
			}
			link.port = await serial.requestPort();
			if (this.link !== link) throw Error('串口选择已取消');
			link.opening = link.port.open({ baudRate: baud, dataBits: 8, parity: 'none', stopBits: 1, flowControl: 'none' });
			await link.opening;
			if (this.link !== link) throw Error('串口连接已取消');
			link.reader = link.port.readable.getReader();
			link.writer = link.port.writable.getWriter();
			link.disconnect = () => this.drop(link, '串口已断开，请重新选择设备');
			link.port.addEventListener('disconnect', link.disconnect);
			this.receive(link);
			this.status('connected', '设备串口已连接 · ' + baud + ' · 8N1');
		}
		catch (error) {
			const message = this.link !== link || error.name === 'NotFoundError' ? '已取消串口选择'
				: ['SecurityError', 'NotAllowedError'].includes(error.name) ? '串口访问被拒绝，请检查宿主的 Web Serial 权限'
					: link.unsupported ? '当前窗口不支持 Web Serial，请检查宿主权限'
						: '串口连接失败，请检查端口占用、权限和波特率';
			if (this.link === link) await this.drop(link, message, 'error');
			throw Error(message);
		}
	}

	async close() {
		if (this.link) await this.drop(this.link, '已断开设备串口');
		else await this.closing;
	}

	drop(link, message, state = 'disconnected') {
		if (this.link !== link) return this.closing;
		this.link = null;
		if (link.disconnect) link.port.removeEventListener('disconnect', link.disconnect);
		const release = (stream, action) => {
			if (!stream) return;
			// abort() can wait for a stalled underlying write forever.
			// Initiate cancellation, then return the lock before port.close().
			try { Promise.resolve(stream[action]()).catch(() => {}); }
			catch { /* Device removal may already have errored the stream. */ }
			finally { stream.releaseLock(); }
		};
		this.closing = (async () => {
			release(link.reader, 'cancel');
			release(link.writer, 'abort');
			if (!link.opening) return;
			try { await link.opening; }
			catch { return; }
			try { await link.port.close(); }
			catch { this.status('error', '串口释放失败，请确认设备是否已拔出或仍被占用'); }
		})().finally(() => { this.closing = null; });
		if (this.request) this.finish(this.request, state, message + '，请求未确认');
		else this.status(state, message);
		if (link.writer && state !== 'disconnected') this.status('disconnected', message);
		return this.closing;
	}

	static values(data) {
		const { kp, ki, kd, target } = data ?? {};
		if (![kp, ki, kd, target].every(Number.isFinite)) throw Error('请提供有效的 Kp、Ki、Kd 和目标值');
		return { kp, ki, kd, target };
	}

	static template(text, mode) {
		if (typeof text !== 'string' || text.length > 256 || /[\x00-\x1f\x7f\u2028\u2029]/.test(text))
			throw Error('串口模板需为单行文字，最多 256 个字符');
		const fields = [];
		const parts = text.split(/(\{(?:seq|kp|ki|kd|target)\})/);
		for (const [i, s] of parts.entries()) {
			if (i % 2) {
				const key = s.slice(1, -1);
				if (fields.includes(key)) throw Error('每个串口占位符只能使用一次');
				fields.push(key);
			}
			else if (/[{}]/.test(s)) throw Error('模板仅支持 {seq}、{kp}、{ki}、{kd}、{target}');
			else if (i && i < parts.length - 1 && !/[^+\d.eE-]/.test(s))
				throw Error('请用空格、逗号或其他明确分隔符隔开参数');
		}
		if (!fields.includes('seq')) throw Error('串口模板必须包含 {seq}，用于核对回执');
		if (mode === 'read' && fields.length !== 1) throw Error('读命令仅支持 {seq}');
		if (mode === 'write' && fields.length !== 5) throw Error('写命令或读回执需包含 {seq} 和四个参数');
		if (mode === 'ack' && fields.length !== 1 && fields.length !== 5)
			throw Error('确认模板需要序号，可额外带齐四个参数');
		return { fields, parts };
	}

	static textReply(template, read) {
		const { fields, parts } = PidSerial.template(template, read ? 'write' : 'ack');
		// Only placeholders introduce captures. User-supplied punctuation
		// is literal, never a regular expression.
		const pattern = parts.map((s, i) => i % 2
			? s === '{seq}' ? '(\\d{1,10})' : '([+\\d.eE-]{1,40})'
			: s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('');
		const parse = new RegExp('^' + pattern + '$');
		return line => {
			const err = /^ERR (\d{1,10})(?: (.*))?$/.exec(line);
			if (err) return { seq: Number(err[1]), ok: false, error: err[2] };
			const match = parse.exec(line);
			if (!match) return;
			const result = { ok: true };
			fields.forEach((name, i) => { result[name] = Number(match[i + 1]); });
			return result;
		};
	}

	prepare(op, values, options = {}) {
		if (!['read', 'write'].includes(op)) throw Error('仅支持读取或写入 PID 参数');
		const { format = 'json', eol = 'lf', timeout = 2000 } = options;
		if (!['lf', 'crlf'].includes(eol)) throw Error('请选择 LF 或 CRLF');
		if (!Number.isInteger(timeout) || timeout < 100 || timeout > 30000) throw Error('超时需为 100～30000 毫秒的整数');
		const seq = this.seq;
		const data = { op, seq, ...(op === 'write' ? PidSerial.values(values) : {}) };
		let line, parse;
		if (format === 'json') {
			line = JSON.stringify(data);
			parse = JSON.parse;
		}
		else if (format === 'text') {
			const { write = 'PID {seq} {kp} {ki} {kd} {target}', read = 'GET {seq}',
				ack = 'OK {seq} {kp} {ki} {kd} {target}' } = options;
			const { parts } = PidSerial.template(op === 'read' ? read : write, op);
			line = parts.map((s, i) => i % 2 ? String(data[s.slice(1, -1)]) : s).join('');
			parse = PidSerial.textReply(ack, op === 'read');
			if (parse(line)) throw Error('请区分命令和回执模板，避免将串口回显误判为确认');
		}
		else throw Error('请选择 JSON 或文本协议');
		return { op, seq, timeout, parse, line: line + (eol === 'crlf' ? '\r\n' : '\n') };
	}

	preview(op, values, options) {
		return this.prepare(op, values, options).line;
	}

	async send(op, values, options) {
		if (!this.connected) throw Error('请先选择并连接设备串口');
		if (this.pending) throw Error('上一条命令仍在等待确认，请勿重复发送');
		const link = this.link;
		const request = this.prepare(op, values, options);
		link.late = null;
		this.seq = this.seq === 0x7fffffff ? 1 : this.seq + 1;
		return new Promise((resolve, reject) => {
			this.request = Object.assign(request, { resolve, reject });
			request.timer = setTimeout(() => {
				if (this.request !== request) return;
				const message = '序号 ' + request.seq + ' 超时，设备是否生效未知，请读回核对';
				if (!request.sent) this.drop(link, message + '，已断开串口', 'timeout');
				else {
					link.late = request;
					this.finish(request, 'timeout', message);
				}
			}, request.timeout);
			this.status('sending', '正在发送序号 ' + request.seq);
			this.write(link, request);
		});
	}

	async write(link, request) {
		try {
			await link.writer.write(new TextEncoder().encode(request.line));
			if (request !== this.request) return;
			request.sent = true;
			this.status('sent', '已发送序号 ' + request.seq + '，等待设备确认');
			// An immediate loopback can arrive before write() resolves.
			if (request.reply) this.confirm(request, request.reply);
		}
		catch {
			this.drop(link, '串口写入失败，设备状态未知，请重新连接并读回核对', 'error');
		}
	}

	finish(request, state, message, values) {
		if (request !== this.request) return;
		clearTimeout(request.timer);
		this.request = null;
		this.status(state, message, values);
		if (state === 'confirmed') request.resolve(values);
		else request.reject(Error(message));
	}

	confirm(request, reply) {
		const id = '序号 ' + request.seq;
		if (!reply.ok) {
			const reason = typeof reply.error === 'string' ? reply.error.slice(0, 100) : '';
			this.finish(request, 'rejected', '设备拒绝' + id + (reason ? ' · ' + reason : ''));
			return;
		}
		const hasValues = ['kp', 'ki', 'kd', 'target'].some(key => Object.hasOwn(reply, key));
		let values;
		if (request.op === 'read' || hasValues) {
			try { values = PidSerial.values(reply); }
			catch {
				this.finish(request, 'error', id + ' 的回执缺少有效参数，请检查固件协议');
				return;
			}
		}
		this.finish(request, 'confirmed', '设备已确认' + id + (values ? '，已读回参数' : '，未返回参数'), values);
	}

	async receive(link) {
		const decoder = new TextDecoder('utf-8', { fatal: true });
		const bytes = new Uint8Array(2048);
		let length = 0, start;
		try {
			while (this.link === link) {
				const { done, value } = await link.reader.read();
				if (this.link !== link) return;
				if (done) break;
				for (const byte of value) {
					if (byte !== 10) {
						if (!length) start = this.request ?? link.late;
						if (length < bytes.length) bytes[length++] = byte;
						else length = bytes.length + 1; // discard the entire oversized line
						continue;
					}
					const size = length;
					length = 0;
					if (!size || size > bytes.length || !start || start !== (this.request ?? link.late) || start.reply) continue;
					let reply;
					try {
						const end = bytes[size - 1] === 13 ? size - 1 : size;
						reply = start.parse(decoder.decode(bytes.subarray(0, end)));
					}
					catch { continue; }
					if (reply?.seq !== start.seq || typeof reply.ok !== 'boolean') continue;
					if (start === link.late) {
						link.late = null;
						this.status('late', '已忽略序号 ' + start.seq + ' 的迟到回执，请重新读回核对');
					}
					else if (start.sent) this.confirm(start, reply);
					else start.reply = reply;
				}
			}
		}
		catch {
			this.drop(link, '串口读取异常，请检查连线和波特率后重新连接', 'error');
			return;
		}
		this.drop(link, '设备串口已断开');
	}
}
