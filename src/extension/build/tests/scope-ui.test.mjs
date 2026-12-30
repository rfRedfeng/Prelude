import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { Recorder } from '../../src/signals/recorder.ts';

const html = readFileSync(new URL('../../iframe/scope.html', import.meta.url), 'utf8');
const code = html.split('<script type="module">')[1].split('</script>')[0];
const telemetry = 'esp-cosim-telemetry-v51';
const clips = [
	{ channel: 'GND', net: 'g', label: 'GND' },
	{ channel: 'D2', net: 'pin', label: 'U2.7' },
];

// Run the shipped module with a minimal window adapter. Measurements and
// captured rows use the same recorder and ps timestamps as the actual panel.
function panel() {
	const listeners = new Map();
	const commands = [];
	const bus = {
		subscribe: (topic, fn) => listeners.set(topic, fn),
		publish: (_, message) => commands.push(message),
	};
	const noop = () => {};
	const context = new Proxy({}, { get: () => noop });
	function node() {
		return {
			clientWidth: 820,
			clientHeight: 310,
			style: { setProperty: noop },
			classList: { toggle: noop },
			children: [],
			append(...nodes) { this.children.push(...nodes); },
			getContext: () => context,
			setAttribute: noop,
			replaceChildren: noop,
			add: noop,
		};
	}
	const el = Object.fromEntries([...html.matchAll(/ id="([^"]+)"([^>]*)>/g)].map(([, id, attrs]) => [
		id,
		{ ...node(), disabled: /\bdisabled\b/.test(attrs) },
	]));
	el.threshold.valueAsNumber = 1.65;
	el.duration.value = '250';
	el.edge.value = 'up';
	runInNewContext(code, {
		eda: { sys_MessageBus: bus },
		Option: class {},
		document: { body: node(), createElement: node, getElementById: id => el[id] },
		window: { addEventListener: noop },
		setInterval: noop,
		installGrip: noop,
	});
	function emit(suffix, message) {
		listeners.get(telemetry + suffix)(message);
	}
	const identity = { startedAt: 't1', connected: true, panels: ['@analyzer', '@scope'] };
	function send(recorder, options = {}) {
		emit('-scope', { ...identity, scope: { clips, ...recorder.status(), ...options } });
	}
	return { el, commands, emit, send, identity };
}

function samples(values) {
	const recorder = new Recorder();
	recorder.begin(clips);
	for (const [us, voltage] of values) {
		const nodes = new Map([['g', 0.25]]);
		if (voltage != null)
			nodes.set('pin', voltage + 0.25);
		recorder.observe(us * 1e6, nodes);
	}
	return recorder;
}

test('示波器分开处理全局快照、逻辑分析仪与自身的采集控制', () => {
	const { el, commands, emit, identity } = panel();
	const s = { clips, ...new Recorder().status() };
	assert.equal(commands.shift(), 'snapshot');
	emit('', { ...identity, scope: s, analyzer: s });
	assert.equal(el.record.disabled, true);
	emit('', { ...identity, oscilloscope: s });
	assert.equal(el.record.disabled, false);
	assert.equal(el.source.value, '2');
	el.record.onclick();
	el.meter.onclick();
	assert.deepEqual(JSON.parse(JSON.stringify(commands)), [
		{ slot: 1, startedAt: 't1', type: 'acquisition', duration: 250 },
		{ slot: 1, startedAt: 't1', type: 'meter' },
	]);
	emit('-scope', { ...identity, scope: { ...s, armed: 250 } });
	el.record.onclick();
	assert.equal(commands.at(-1).duration, 0);
});

test('单个上升沿可定位和测量相对地电压，不虚构频率或占空比', () => {
	const { el, send } = panel();
	const r = samples([[0, 0.002], [280, 3.195]]);
	r.advance(500e6);
	send(r);
	el.trigger.onclick();
	assert.equal(el.valueA.textContent, '0.0020 V');
	assert.equal(el.valueB.textContent, '3.1950 V');
	assert.equal(el.valueDelta.textContent, '3.1930 V');
	assert.equal(el.freq.textContent, '—');
	assert.equal(el.duty.textContent, '—');
	assert.match(el.note.textContent, /280 µs/);
	el.edge.value = 'down';
	el.edge.onchange();
	el.trigger.onclick();
	assert.match(el.note.textContent, /没有匹配/);
	el.channels.children[2].onclick();
	assert.equal(el.trigger.disabled, true);
	assert.equal(el.valueA.textContent, '—');
	el.channels.children[2].onclick();
	send(r, { edited: true });
	assert.equal(el.valueB.textContent, '—');
	assert.equal(el.record.disabled, true);
});

test('示波器仅统计当前视窗中完整的 PWM 周期，未知电压打断周期', () => {
	const { el, send } = panel();
	const edges = [[0, 0], [100, 3.3], [350, 0], [1100, 3.3], [1350, 0]];
	send(samples(edges));
	assert.equal(el.freq.textContent, '1 kHz');
	assert.equal(el.duty.textContent, '25.00 %');
	el.edge.value = 'down';
	el.edge.onchange();
	assert.equal(el.duty.textContent, '25.00 %');
	el.plus.onclick();
	assert.equal(el.freq.textContent, '—');
	el.auto.onclick();
	assert.equal(el.duty.textContent, '25.00 %');
	send(samples([...edges.slice(0, 3), [400, null], ...edges.slice(3)]));
	assert.equal(el.freq.textContent, '—');
	assert.equal(el.duty.textContent, '—');
});

test('示波器按采集轮次顺序接收分片，拒绝过期及乱序样本', () => {
	const { commands, el, send, emit } = panel();
	const r = new Recorder();
	r.begin(clips);
	r.request(1);
	for (let n = 0; n <= 600; n++)
		r.observe(n * 1e6, new Map([['pin', n % 2 * 3.3], ['g', 0]]));
	r.advance(1e9);
	send(r);
	const { id } = r.status().segment;
	assert.equal(commands.at(-1).index, 0);
	const first = { ...r.chunk(id, 0), startedAt: 't1' };
	const last = { ...r.chunk(id, 1), startedAt: 't1' };
	emit('-scope-segment', { ...first, startedAt: 'prior' });
	emit('-scope-segment', last);
	assert.equal(commands.at(-1).index, 0);
	emit('-scope-segment', first);
	assert.equal(commands.at(-1).index, 1);
	assert.equal(el.csv.disabled, true);
	emit('-scope-segment', last);
	assert.equal(el.csv.disabled, false);
	assert.match(el.stats.textContent, /601 组/);
	assert.equal(el.freq.textContent, '500 kHz');
	el.csv.onclick();
	assert.equal(commands.at(-1).id, id);
	send(r, { clips: [] });
	assert.equal(el.csv.disabled, true);
	assert.equal(el.freq.textContent, '—');
});
