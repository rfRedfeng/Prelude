import type { Board } from './board.ts';
import type { Simulation } from './session.ts';
import { telemetry } from './monitor.ts';
import { comProfile, serialPins } from './registry.ts';
import { SerialBridge } from './serial-bridge.ts';
import { baudRates } from './signals/serial-device.ts';

interface Request {
	slot: number;
	action: 'poll' | 'save' | 'send' | 'bridge' | 'disconnect';
	session?: string;
	bytes?: number[];
	after?: number;
	baud?: number;
	token?: string;
	nonce?: string;
}

export class ComPanel {
	readonly baud = new Map<string, number>();
	private bridges = new Map<string, SerialBridge>();

	disconnect() {
		for (const bridge of this.bridges.values())
			bridge.close();
		this.bridges.clear();
	}

	receive(command: Request, slots: string[], board: Board, sim: Simulation | undefined, locked: boolean) {
		const { slot, action, baud, session, after, nonce } = command;
		if (!Number.isInteger(slot))
			return;
		const uid = slots[slot];
		const part = board.parts.find(p => p.uid === uid && p.profile === comProfile);
		if (!part)
			return;
		const engine = sim?.engine;
		const device = engine && 'peripherals' in engine ? engine.peripherals.terminals.get(uid) : undefined;
		let error: string | undefined;
		try {
			if (action === 'save') {
				if (locked || sim || !baud || !baudRates.includes(baud))
					throw new Error('请停机后选择有效的串口波特率');
				this.baud.set(uid, baud);
			}
			else if (action !== 'poll') {
				if (!device || session !== device.session)
					throw new Error('串口会话已结束');
				if (action === 'disconnect') {
					this.bridges.get(uid)?.close();
					this.bridges.delete(uid);
				}
				else if (locked || engine?.paused) {
					throw new Error('请在正常运行时使用串口');
				}
				else if (action === 'bridge') {
					const link = this.bridges.get(uid) ?? new SerialBridge(device);
					this.bridges.set(uid, link);
					link.connect(command.token ?? '');
				}
				else if (action === 'send') {
					device.send(command.bytes ?? []);
				}
			}
		}
		catch (e) {
			error = e instanceof Error ? e.message : '操作失败';
		}
		return eda.sys_MessageBus.publish(`${telemetry}-com-${slot}`, {
			ref: part.ref,
			pins: serialPins(part),
			baud: this.baud.get(uid) ?? 115200,
			error,
			running: !!device,
			paused: !!engine?.paused,
			nonce: typeof nonce === 'string' ? nonce.slice(0, 128) : undefined,
			...(device?.report(session === device.session ? after : 0)
				?? { session: '', start: 0, bytes: [], rxBytes: 0, txBytes: 0, errors: 0 }),
			...(this.bridges.get(uid)?.report() ?? { bridge: 'off' }),
		});
	}
}
