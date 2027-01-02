import { configurable, powerSettings } from '../../core/devices/power.ts';
import type { BindingRow, Choice, Choices, RawPage } from './bindings.ts';
import type { Board } from './board.ts';
import { bindingState, compileBindings } from './bindings.ts';

const configKey = 'prelude.bindings.v1';
const frameId = 'cosimBindings';
const control = 'prelude-map-control-v1';
const telemetry = 'prelude-map-state-v1';

interface Settings {
	variants: Record<string, Choices>;
	manual: Choices;
	templates: Choices;
}
interface Request {
	type: 'save' | 'apply';
	token: string;
	bindings: Choices;
	remember: string[];
	forget?: string[];
}
type Command = Request | { type: 'snapshot' } | { type: 'resize'; width: number; height: number };

// Use opaque lookup keys. Do not copy the schematic, catalogue, nets, or page
// identifiers to extension preferences. The signature deliberately excludes nets.
function signature(text: string) {
	let h = 0xCBF29CE484222325n;
	for (let i = 0; i < text.length; i++)
		h = BigInt.asUintN(64, (h ^ BigInt(text.charCodeAt(i))) * 0x100000001B3n);
	return h.toString(16);
}
function instanceKey(scope: string, row: BindingRow) {
	const pins = row.pins.map(p => [p.number, p.name]).sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1);
	return signature(JSON.stringify([scope, row.uid, row.templateKey, row.mpn, row.footprint, pins]));
}

function readConfig(optional = false): Settings {
	let stored: Settings | undefined;
	try { stored = eda.sys_Storage.getExtensionUserConfig(configKey) as Settings | undefined; }
	catch {
		if (!optional) throw Error('无法读取映射配置，已取消保存以保留原设置');
	}
	return { manual: { ...stored?.manual }, templates: { ...stored?.templates }, variants: { ...stored?.variants } };
}

function clean(choice: Choice) {
	if (typeof choice?.profile !== 'string' || !choice.profile || !choice.pins || typeof choice.pins !== 'object'
		|| Array.isArray(choice.pins) || Object.values(choice.pins).some(n => typeof n !== 'string')) {
		throw new Error('无效的器件映射');
	}
	const power = configurable(choice.profile) ? powerSettings(choice.profile, choice.power) : undefined;
	if (choice.disabled !== undefined && typeof choice.disabled !== 'boolean') throw Error('启用状态无效');
	return { ...(choice.disabled && { disabled: true }),
		...(choice.maxVolts !== undefined && { maxVolts: choice.maxVolts }),
		// Older candidates treated the 555 high-level offset as a reverse path.
		...(choice.profile !== 'ti.ne555' && choice.maxReverseMa !== undefined && { maxReverseMa: choice.maxReverseMa }),
		profile: choice.profile, ...(power && { power }), pins: choice.profile === 'ignore' ? {} : { ...choice.pins } };
}
function same(a: Choice | undefined, b: Choice) {
	return a?.profile === b.profile && a.disabled === b.disabled && a.maxVolts === b.maxVolts && a.maxReverseMa === b.maxReverseMa
		&& JSON.stringify(a.power) === JSON.stringify(b.power) && Object.keys(a.pins).length === Object.keys(b.pins).length
		&& Object.entries(b.pins).every(([logical, physical]) => a.pins[logical] === physical);
}

export function loadBindings(raw: RawPage, scope: string): Settings {
	const stored = readConfig(true);
	const manual: Choices = Object.create(null);
	const templates: Choices = Object.create(null);
	const variants: Settings['variants'] = Object.create(null);
	for (const row of bindingState(raw).rows) {
		const key = instanceKey(scope, row);
		const direct = stored.manual[key];
		if (stored.variants[key])
			variants[row.uid] = stored.variants[key];
		if (direct)
			manual[row.uid] = clean(direct);
		const template = row.templateKey && stored.templates[signature(row.templateKey)];
		if (template && !configurable(template.profile))
			templates[row.templateKey] = clean(template);
	}
	return { manual, templates, variants };
}

function prepare(raw: RawPage, scope: string, rows: BindingRow[], request: Request) {
	if (!request.bindings || typeof request.bindings !== 'object' || Array.isArray(request.bindings)
		|| !Array.isArray(request.remember) || !Array.isArray(request.forget ?? [])) {
		throw new Error('绑定数据格式无效');
	}
	const choices = Object.fromEntries(Object.entries(request.bindings).map(([uid, value]) => [uid, clean(value)]));
	const byId = new Map(rows.map(row => [row.uid, row]));
	if (byId.size !== rows.length || Object.keys(choices).some(uid => !byId.has(uid)))
		throw new Error('器件清单不匹配，请重新打开原理图');
	// Save may omit unbound instances, but a submitted mapping must be valid.
	const checked = bindingState(raw, choices);
	const saved = readConfig();
	for (const row of checked.rows) {
		const key = instanceKey(scope, row);
		const previous = byId.get(row.uid)!;
		if (!Object.hasOwn(choices, row.uid)) {
			if (request.type === 'apply')
				throw new Error(`${row.ref} 未绑定，请选择模型或明确选择仅保留图形`);
			delete saved.manual[key];
			continue;
		}
		if (row.origin !== 'manual')
			throw new Error(`${row.ref} · ${row.reason || '请核对模型及引脚'}`);
		// Remember ports per instance and target, never the firmware bytes.
		for (const choice of [previous.choice, choices[row.uid]]) {
			if (choice && checked.models.some(m => m.category === 'mcu' && m.id === choice.profile))
				saved.variants[key] = { ...saved.variants[key], [choice.profile]: clean(choice) };
		}
		// Posting the whole table must not turn automatic matches into permanent overrides.
		if ((previous.origin !== 'auto' && previous.origin !== 'template') || !same(previous.choice, choices[row.uid]))
			saved.manual[key] = choices[row.uid];
	}
	const changes = new Map<string, Choice | null>();
	for (const uid of request.forget ?? []) {
		const key = byId.get(uid)?.templateKey;
		if (!key)
			throw new Error('找不到需要取消的模板');
		changes.set(signature(key), null);
	}
	for (const uid of request.remember) {
		const row = byId.get(uid);
		const choice = choices[uid];
		if (choice && configurable(choice.profile)) throw Error('电源设置仅可绑定到本实例');
		if (!row?.templateKey || !Object.hasOwn(choices, uid) || choice.profile === 'ignore')
			throw new Error('请先为有稳定符号标识的器件选择模型');
		const key = signature(row.templateKey);
		const prior = changes.get(key);
		if (prior === null || (prior && !same(prior, choice)))
			throw new Error(`${row.ref} · 同一符号的模板操作冲突，请只保留一种设置`);
		changes.set(key, { profile: choice.profile, pins: choice.pins });
	}
	for (const [key, choice] of changes) {
		if (choice)
			saved.templates[key] = choice;
		else
			delete saved.templates[key];
	}
	// Forgetting/replacing a shared template must not change another instance
	// already confirmed in this table. Keep those assignments local to the page.
	for (const row of rows) {
		if (row.origin !== 'template' || !Object.hasOwn(choices, row.uid))
			continue;
		const next = changes.get(signature(row.templateKey));
		if (next === null || (next && !same(next, choices[row.uid])))
			saved.manual[instanceKey(scope, row)] = choices[row.uid];
	}
	// Recompute untouched automatic flags if an LDO or connector was just
	// mapped in this very request. Never persist its inferred defaults.
	for (const row of rows) if (row.rail && row.origin === 'auto' && choices[row.uid] && same(row.choice, choices[row.uid])) {
		delete choices[row.uid];
		delete saved.manual[instanceKey(scope, row)];
	}
	for (const row of bindingState(raw, choices).rows)
		if (row.rail && row.choice && !choices[row.uid]) choices[row.uid] = row.choice;
	return { choices, saved };
}

function dimensions(width: number, height: number) {
	const viewport = eda.sys_Window.getViewportSize();
	return {
		width: Math.min(viewport.width - 24, Math.max(540, Math.round(width))),
		height: Math.min(viewport.height - 80, Math.max(370, Math.round(height))),
	};
}

export class BindingPanel {
	private raw: RawPage;
	private scope: string;
	private apply: (board: Board, choices: Choices) => Promise<void>;
	private active: () => Promise<boolean>;
	private subscription?: ISYS_MessageBusTask;
	private token = '';
	private selected?: string;
	private busy = false;

	private confirmed: Choices;
	private allowAnalog: boolean;

	constructor(raw: RawPage, scope: string, apply: (board: Board, choices: Choices) => Promise<void>, active: () => Promise<boolean>, confirmed: Choices = {}, allowAnalog = false) {
		this.allowAnalog = allowAnalog;
		this.raw = raw;
		this.scope = scope;
		this.apply = apply;
		this.active = active;
		this.confirmed = confirmed;
	}

	state() {
		const { manual, templates, variants } = loadBindings(this.raw, this.scope);
		return { ...bindingState(this.raw, { ...this.confirmed, ...manual }, templates), variants };
	}

	async commit(bindings: Choices, remember: string[] = []) {
		if (this.busy)
			throw new Error('器件映射正在提交');
		this.busy = true;
		try {
			await this.submit({ type: 'apply', token: this.token, bindings, remember });
		}
		finally { this.busy = false; }
	}

	private publish(extra: { error?: string; saved?: boolean; focus?: boolean } = {}) {
		if (!this.token)
			return;
		const state = this.state();
		const { templates } = readConfig();
		const remembered = state.rows.filter(r => r.templateKey && Object.hasOwn(templates, signature(r.templateKey))).map(r => r.uid);
		eda.sys_MessageBus.publish(telemetry, { ...state, token: this.token, selected: this.selected, remembered, ...extra });
	}

	private async submit(request: Request) {
		const { token } = request;
		if (!await this.active() || this.token !== token)
			throw new Error('当前图页已切换或已修改，请重新打开映射面板');
		const previous = readConfig();
		const { choices, saved } = prepare(this.raw, this.scope, this.state().rows, request);
		const board = request.type === 'apply' ? compileBindings(this.raw, choices, this.allowAnalog) : undefined;
		if (!await eda.sys_Storage.setExtensionUserConfig(configKey, saved))
			throw new Error('保存绑定失败，请检查扩展配置');
		if (!board) {
			if (this.token === token) this.publish({ saved: true });
			return;
		}
		try {
			if (!await this.active() || this.token !== token)
				throw new Error('图页已切换或已修改，请回到原图重新应用');
			await this.apply(board, choices);
		}
		catch (error) {
			const unchanged = JSON.stringify(readConfig()) === JSON.stringify(saved);
			const restored = unchanged && await eda.sys_Storage.setExtensionUserConfig(configKey, previous);
			throw new Error(`应用失败，${restored ? '已恢复原配置' : '请核对本地绑定'} · ${error instanceof Error ? error.message : String(error)}`);
		}
		if (this.token === token)
			await this.close();
	}

	private async receive(command: Command) {
		if (!this.token || !command)
			return;
		const token = this.token;
		try {
			if (command.type === 'snapshot')
				return this.publish();
			if (command.type === 'resize') {
				if (Number.isFinite(command.width) && Number.isFinite(command.height))
					await eda.sys_IFrame.modifyIFrame(frameId, dimensions(command.width, command.height));
				return;
			}
			if (this.busy || (command.type !== 'save' && command.type !== 'apply'))
				return;
			if (command.token !== token)
				return this.publish({ error: '此操作已过期，请在当前窗口重新确认' });
			this.busy = true;
			try {
				await this.submit(command);
			}
			finally {
				this.busy = false;
			}
		}
		catch (error) {
			if (token === this.token)
				eda.sys_MessageBus.publish(telemetry, { token, error: error instanceof Error ? error.message : String(error) });
		}
	}

	private detach() {
		this.subscription?.cancel();
		this.subscription = undefined;
		this.token = '';
	}

	async open(selected?: string) {
		const frame = eda.sys_IFrame;
		this.selected = selected;
		if (this.subscription && await frame.isIFrameAlreadyExist(frameId) && await frame.showIFrame(frameId))
			return this.publish({ focus: true });
		this.detach();
		const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
		this.token = token;
		this.subscription = eda.sys_MessageBus.subscribe(control, command => this.receive(command));
		try {
			const { width, height } = dimensions(760, 540);
			const opened = await frame.openIFrame('/iframe/bindings.html', width, height, frameId, {
				title: '仿真模型与引脚',
				grayscaleMask: false,
				maximizeButton: true,
				minimizeButton: true,
				minimizeStyle: 'collapsed',
				buttonCallbackFn: (button) => {
					if (button === 'close' && this.token === token)
						this.detach();
				},
			});
			if (!opened)
				throw new Error('无法打开器件映射窗口');
			this.publish();
		}
		catch (error) {
			if (this.token === token)
				this.detach();
			throw error;
		}
	}

	async close() {
		if (!this.subscription)
			return;
		this.detach();
		await eda.sys_IFrame.closeIFrame(frameId);
	}
}
