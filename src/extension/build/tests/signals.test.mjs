import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import test from 'node:test';
import { decode } from '../../../core/measurement/decode.mjs';
import JSZip from 'jszip';
import { capacitance, convert } from '../../src/board.ts';
import { defaults, solve } from '../../src/circuit.ts';
import { channels } from '../../src/devices.ts';
import { Targets, targets } from '../../src/firmware.ts';
import { runInterval } from '../../src/port-session.ts';
import { definition } from '../../src/registry.ts';
import { capture, describeConnections } from '../../src/report.ts';
import { Simulation } from '../../src/session.ts';
import { Capture } from '../../src/signals/capture.ts';
import { meterPins, WireEngine } from '../../src/signals/engine.ts';
import { Network } from '../../src/signals/network.ts';
import { Peripherals } from '../../src/signals/peripherals.ts';
import { Recorder } from '../../src/signals/recorder.ts';
import { fixture, symbols } from './fixture.mjs';

test('示波器按本轮灯体通道还原 A/K，共地、非接地阴极与重排均按图取值', () => {
	const page = fixture();
	const board = convert(symbols(page), page.components, []);
	const [first, second] = board.leds;
	second.nets[1] = 'return-via-resistor';
	const xml = board.resistors.map((r, i) => `<item itemtype="Resistor" CircId="Resistor-${i}" Resistance="${r.ohms} Ω"/>`).join('')
		+ '<item itemtype="Led" CircId="Led-31"/><item itemtype="Led" CircId="Led-9"/>'
		+ ['Led-9-rPin', 'Led-9-lPin', 'Led-31-lPin', 'Led-31-rPin', 'Ground-6-Gnd']
			.map((name, i) => `<item itemtype="Probe" CircId="Probe-${i + 1}" voltMes="${name}"/>`).join('');
	const lights = channels(xml, [second.uid, first.uid]);
	const measured = new Set([first.nets[2], second.nets[2]]);
	const resolve = () => meterPins(board, xml, board.resistors.map(r => r.uid), measured, lights);
	const probes = resolve();
	assert.equal(probes.get('Probe-1-Led-9-rPin'), 'GND');
	assert.equal(probes.get('Probe-2-Led-9-lPin'), first.nets[2]);
	assert.equal(probes.get('Probe-3-Led-31-lPin'), second.nets[2]);
	assert.equal(probes.has('Probe-4-Led-31-rPin'), false);
	assert.equal(probes.get('Probe-5-Ground-6-Gnd'), 'GND');
	measured.add(second.nets[1]);
	assert.equal(resolve().get('Probe-4-Led-31-rPin'), 'return-via-resistor');
	lights.delete(first.uid);
	assert.throws(resolve, /灯体通道/);
});

function schematic({ cap, transistor, series, addr = 'GND', swap = false, secondAddr, noPull = false } = {}) {
	const page = fixture();
	page.parts = page.parts.slice(0, 1);
	const chip = page.components['instance-U9'];
	page.components = { 'instance-U9': chip };
	for (const p of Object.values(chip.pinInfoMap))
		p.net = ({ 1: '3V3', 2: '3V3', 4: swap ? 'C' : 'D', 5: swap ? 'D' : 'C', 9: 'GND', 19: 'GND' })[p.number] || '';
	function add(ref, id, nets, Value) {
		const def = definition(id);
		const pins = def.pins.map(({ number, label }, i) => [number, label, i * 10, page.parts.length * 100]);
		page.parts.push({ uid: ref, pos: [ref, 0, 0, pins] });
		page.components[ref] = {
			props: { 'Designator': ref, 'Manufacturer Part': id === 'generic.capacitor' ? 'test MLCC' : def.match.mpn, Value },
			pinInfoMap: Object.fromEntries(pins.map(([number, name], i) => [i, { number, name, net: nets[i] }])),
		};
	}
	add('TH8', 'sensirion.sht31-dis-b2', [series ? 'SD' : 'D', addr, '', 'C', '3V3', '', '', 'GND', '']);
	if (secondAddr)
		add('TH9', 'sensirion.sht31-dis-b2', ['D', secondAddr, '', 'C', '3V3', '', '', 'GND', '']);
	if (!noPull)
		add('R1', 'generic.resistor', ['D', '3V3'], '10k');
	add('R2', 'generic.resistor', ['C', '3V3'], '10k');
	if (cap)
		add('C1', 'generic.capacitor', ['D', 'GND'], cap);
	if (series) {
		add('R3', 'generic.resistor', ['D', 'X'], '0R');
		add('K8', 'bzcn.tsa016', ['X', '', 'SD', '']);
		add('R4', 'generic.resistor', ['SD', '3V3'], '10k');
	}
	if (transistor) {
		add('Q1', 'onsemi.mmbt3904', ['B', 'GND', 'C']);
		add('R3', 'generic.resistor', ['B', 'Y'], '10k');
		add('K8', 'bzcn.tsa016', ['Y', '', '3V3', '']);
	}
	const board = convert(symbols(page), page.components, []);
	board.pinSimulation = true;
	return board;
}

test('传感器回查真实主控位号和端口，共线或地址冲突不能虚构唯一的主控', () => {
	const board = schematic({ secondAddr: 'GND' });
	const chip = board.controllers[0];
	const other = { part: { ...chip.part, ref: 'IC2', uid: 'ic-2' }, gpio: new Map([[5, 'elsewhere']]) };
	board.controllers.unshift(other);
	board.parts.unshift(other.part);
	board.mcu = other.part;
	board.gpio = other.gpio;
	assert.match(solve(board, new Set(), 0, 0).issues.join(' '), /同一总线使用地址 0x44/);
	const buses = () => describeConnections(board, board).buses;
	assert.ok(buses().every(bus => bus.lines.every(line => line.mcuRef === 'U9')));
	other.gpio.set(5, 'D');
	assert.deepEqual(buses()[0].lines.filter(p => p.role === 'SDA').map(p => p.mcuRef).sort(), ['IC2', 'U9']);
	assert.deepEqual(solve(schematic({ secondAddr: '3V3' }), new Set(), 0, 0).issues, []);
});

test('无外部上拉时保留悬空端点，逻辑分析仪能区别悬空、主动低、带上拉的高', () => {
	const board = schematic({ noPull: true });
	assert.match(solve(board, new Set(), 0, 0).issues.join(' '), /缺少外部上拉/);
	const net = new Network(board, defaults());
	const r = new Recorder();
	r.begin([{ net: 'GND', channel: 'GND' }, { net: 'D', channel: 'D0' }]);
	r.request(1);
	const sample = (ps, drives) => {
		net.drive(drives, new Set(), ps);
		r.observe(ps, net.v, net.floating);
	};
	sample(0, []);
	sample(1, [{ a: 'D', b: 'GND', r: 30, drop: 0 }]);
	sample(2, []);
	sample(3, [{ a: 'D', b: '3V3', r: 45000, drop: 0 }]);
	r.stop();
	const rows = r.chunk(r.status().segment.id, 0).rows;
	assert.deepEqual(rows.slice(0, 3).map(row => row[1]), [null, 0, null]);
	assert.ok(rows[3][1] > 3.29);
});

test('导入按主控实例和注册型号绑定，同名文件或同位号不能覆盖目标检查', async () => {
	const registry = new Targets();
	const mcu = schematic().mcu;
	const target = targets.get(mcu.profile);
	registry.register(mcu.profile, target);
	assert.throws(() => registry.register(mcu.profile, target), /重复/);
	const data = new Uint8Array(48);
	data.set([0xE9, 1]);
	data[12] = 5;
	data[47] = 0xEF;
	const image = registry.bind(mcu, 'test.bin', data);
	assert.ok(registry.matches(image, mcu));
	assert.ok(!registry.matches(image, { ...mcu, uid: 'other' }));
	assert.ok(!registry.matches(image, { ...mcu, profile: 'different' }));
	await assert.rejects(registry.start({ ...mcu, profile: 'different' }, image, () => assert.fail()), /不匹配/);
	assert.throws(() => registry.get('unknown'), /未安装/);
	assert.throws(() => registry.bind(mcu, 'firmware.bin', new TextEncoder().encode('setup()')), /合并/);
});

test('长采集回绕后按绝对边沿编号回看，时间与双通道电平可导出', async () => {
	const recorder = new Capture({ SDA: 5, SCL: 6 }, 1024);
	for (let i = 0; i < 1100000; i++)
		recorder.sample(i, !!(i & 1), false);
	const view = recorder.window(1);
	assert.equal(view.edges.length, 512);
	assert.equal(view.begin, recorder.first);
	assert.equal(view.end, recorder.edgeCount - 512);
	assert.ok(recorder.first > 1000000);
	assert.equal(recorder.window().edges.at(-1).ns, String(1099999 * 6.25));
	const vcd = await recorder.vcd().text();
	assert.match(vcd, /SDA_GPIO5/);
	assert.match(vcd, /SCL_GPIO6/);
	assert.ok(vcd.endsWith(`#${1099999 * 6250}\n1!\n`));
});

test('定时采集保留空闲电平，在采集前开始的半个字节不解码，后续边沿不覆盖', async () => {
	const cap = new Capture({ SDA: 5, SCL: 6 });
	const idle = cap.record(0, 5);
	cap.copy(idle, 8000);
	assert.equal(idle.status().count, 0);
	assert.match(await idle.vcd().text(), /#0\n1!\n1"\n#5000000000/);
	cap.sample(1600000, false, true);
	cap.sample(1600010, false, false);
	const mid = cap.record(1.01e4, 5);
	for (let i = 0; i < 30; i++) cap.sample(1700000 + i * 20, false, !!(i % 2));
	cap.copy(mid, 18000);
	assert.equal(mid.status().frames, 0);
	const before = mid.chunk(0);
	cap.sample(3200000, true, true);
	cap.copy(mid, 20000);
	assert.deepEqual(mid.chunk(0), before);
});

test('单次采集在 65536 次跳变处封存，双线同时翻转只占一个时刻', async () => {
	const cap = new Capture({ SDA: 5, SCL: 6 });
	const shot = cap.record(1000, 5000);
	for (let i = 1; i <= 65537; i++) {
		const level = !(i & 1);
		cap.sample(160000 + i * 10, level, level);
	}
	cap.copy(shot, 6000);
	const { full, done, count, end, frames } = shot.status();
	assert.deepEqual({ full, done, count, end, frames }, { full: true, done: true, count: 65536, end: 5096, frames: 0 });
	const data = Array.from({ length: 32 }, (_, i) => shot.chunk(i).data).flat();
	assert.equal(data.length, count);
	assert.equal(data.at(-1), 65536 * 10 * 4 + 3);
	assert.equal(shot.chunk(32).data.length, 0);
	const vcd = await shot.vcd().text();
	assert.match(vcd, /#5096000000\n1!\n1"\n/);
	assert.doesNotMatch(vcd, /#5096062500/);
});

test('五秒采集保留最后一个时钟边界，忽略区间外的相邻跳变', async () => {
	const cap = new Capture({ SDA: 2, SCL: 7 });
	const shot = cap.record(0, 5000);
	cap.sample(799999999, false, true);
	cap.sample(800000000, false, false);
	cap.sample(800000001, true, false);
	cap.copy(shot, 5000010);
	assert.equal(shot.status().end, 5000000);
	assert.equal(shot.status().full, false);
	assert.deepEqual(shot.chunk(0).data, [799999999 * 4 + 2, 800000000 * 4]);
	assert.match(await shot.vcd().text(), /#4999999993750\n0!\n#5000000000000\n0"/);
});

test('电容按标称值积分，10 kΩ × 100 pF 在一个时间常数后充到约 63%', () => {
	assert.equal(capacitance('1 μF'), 1e-6);
	assert.throws(() => capacitance('104'));
	const network = new Network(schematic({ cap: '100pF' }), defaults());
	network.drive([{ a: 'D', b: 'GND', r: 0.001, drop: 0 }], new Set(), 0);
	network.drive([], new Set(), 0);
	for (let i = 1; i <= 160; i++) network.advance(i);
	assert.ok(Math.abs(network.v.get('D') / 3.3 - (1 - 1 / Math.E)) < 0.005);
	const [charge] = network.measurements(new Set(['C1']));
	assert.equal(charge.path, '1 → 2');
	assert.ok(Math.abs(charge.ma - (3.3 - charge.drop) / 10) < 1e-7);
	network.drive([{ a: 'D', b: 'GND', r: 330, drop: 0 }], new Set(), 160);
	network.advance(161);
	const [discharge] = network.measurements();
	assert.ok(discharge.ma < 0 && discharge.drop > 1);
	assert.ok(Math.abs(discharge.ma + discharge.drop / 0.33 - (3.3 - discharge.drop) / 10) < 1e-7);
});

test('NPN、按键支路与外部电阻电流守恒，集电极已拉低时不会反向供电', () => {
	const net = new Network(schematic({ transistor: true }), defaults());
	const closed = new Set(['K8']);
	net.drive([], closed, 0);
	const at = path => net.measurements().find(p => p.path === path);
	const ib = at('B → E');
	const ic = at('C → E');
	const contact = at('1 → 3');
	assert.ok(ib.ma > 0 && ic.ma > 0);
	assert.ok(Math.abs(ic.ma - (3.3 - ic.drop) / 10) < 1e-6);
	assert.ok(Math.abs(ib.ma + contact.ma) < 1e-6);
	net.drive([{ a: 'C', b: 'GND', r: 30, drop: 0 }], closed, 2);
	assert.ok(Math.abs(net.v.get('C') - 3.3 * 30 / 10030) < 1e-6);
	assert.equal(at('C → E').ma, 0);
});

test('传感器端口按支路方向测量，高阻释放和悬空均不伪造电流', () => {
	for (const noPull of [false, true]) {
		const board = schematic({ noPull });
		const config = defaults();
		const net = new Network(board, config);
		const ports = new Peripherals(board, solve(board, new Set(), 0, 0, config).wirings, 160);
		const recalc = () => {
			const parts = [];
			ports.stamp(parts);
			net.drive(parts, new Set(), 0);
			return ports.measurements(net).find(r => r.path === 'SDA → VSS');
		};
		const released = recalc();
		if (noPull) {
			assert.equal(released.drop, null);
			assert.equal(released.ma, null);
		}
		else {
			assert.ok(Math.abs(released.drop - 3.3) < 1e-6);
			assert.equal(released.ma, 0);
			ports.sensors.get('TH8').model.sdaLow = true;
			const sink = recalc();
			assert.ok(Math.abs(sink.drop - 3.3 * 30 / 10030) < 1e-6);
			assert.ok(Math.abs(sink.ma - (3.3 - sink.drop) / 10) < 1e-6);
		}
	}
});

if (process.env.COSIM_TEST_INTEGRATED) {
	const { version } = JSON.parse(readFileSync('extension.json'));
	const zip = await JSZip.loadAsync(readFileSync(`build/dist/${process.env.COSIM_DEBUG === '1' ? 'debug/' : ''}local-simulide-cosim_v${version}.eext`), { checkCRC32: true });
	const asset = name => zip.file(`dist/${name}`).async('uint8array');
	const bytes = await asset('sensor.bin');

	async function start(options = {}, image = bytes) {
		const board = schematic(options);
		const settings = defaults();
		const wiring = solve(board, new Set(), 0, 0).wiring;
		const cpu = await targets.start(board.mcu, targets.bind(board.mcu, 'local.bin', image), asset);
		// This fixture explicitly selects SDA and SCL. Production starts without a decoder.
		const engine = new WireEngine(cpu, board, settings, wiring, undefined, new Capture(wiring.pins));
		const sim = new Simulation(board, cpu, image, settings, engine);
		sim.sensor = engine.sensor;
		return sim;
	}

	function advance(sim, us, count = 256) {
		const end = sim.cpu.cycles() + us * 160;
		let attempts = 0;
		while (sim.cpu.cycles() < end) {
			assert.ok(attempts++ < 100000);
			runInterval(sim, count, false);
		}
	}

	test('内核无宿主依赖，拒绝只有应用、截断或应用芯片不符的合并镜像', async () => {
		assert.deepEqual(WebAssembly.Module.imports(await WebAssembly.compile(await asset('c3.wasm'))), []);
		const inspect = targets.get(schematic().mcu.profile).inspect;
		assert.throws(() => inspect(bytes.slice(65536)), /合并/);
		assert.throws(() => inspect(bytes.slice(0, -4096)), /应用分区/);
		const bad = bytes.slice();
		bad[65536 + 12] = 9;
		assert.throws(() => inspect(bad), /不匹配/);
	});

	test('同一镜像通过引脚读取温湿度，跟随输入变化，暂停绝不推进', async () => {
		const sim = await start();
		advance(sim, 50000);
		assert.match(sim.uart, /t=22.50 rh=45.00 CRC=ok/);
		const state = capture(sim);
		assert.deepEqual(state.frames.map(f => f.acks), [[true, true, true], [true, true, true, true, true, true, false]]);
		assert.equal(state.frames[0].writeHex, '24 00');
		assert.equal(state.frames[1].responseHex, '62 be ad 73 33 01');
		sim.engine.paused = true;
		for (let i = 0; i < 100; i++) runInterval(sim, 256);
		assert.deepEqual(capture(sim), state);
		sim.sensor.environment.configure(state.simUs, sim.sensor.inputs.map((f, i) => ({ ...f, value: i ? 66 : -3.5 })));
		sim.engine.paused = false;
		advance(sim, 125000);
		assert.match(sim.uart, /t=-3.50 rh=66.00 CRC=ok/);
		sim.engine.stop();
		assert.throws(() => runInterval(sim, 256), /停止/);
	});

	test('ADDR、缺失上拉、互换 SCL/SDA、过大的 SDA 电容均改变真实固件的执行结果', async () => {
		for (const config of [{ addr: '3V3' }, { swap: true }, { noPull: true }, { cap: '2nF' }]) {
			const sim = await start(config);
			advance(sim, 165000);
			assert.equal(sim.sensor.reads, 0);
			assert.doesNotMatch(sim.uart, /CRC=ok/);
			assert.match(sim.uart, /read failed|CRC error/);
			if (config.addr)
				assert.ok(sim.sensor.frames.every(f => f.address === 68 && !f.ack));
			if (config.cap) {
				sim.engine.setLoad('R1', 1000);
				sim.electrical.resistance.set('R1', 1000);
				advance(sim, 180000);
				assert.match(sim.uart, /CRC=ok/);
			}
		}
	});

	test('SDA 上实际串联的跳线和触点、SCL 上的三极管可以阻断并恢复读数', async () => {
		for (const config of [{ series: true }, { transistor: true }]) {
			const sim = await start(config);
			if (config.transistor)
				sim.toggle('K8');
			advance(sim, 180000);
			assert.match(sim.uart, /read failed/);
			assert.equal(sim.sensor.reads, 0);
			if (config.transistor)
				assert.ok(sim.state.ports.get(6).volts < 0.25);
			sim.toggle('K8');
			advance(sim, 280000);
			assert.match(sim.uart, /CRC=ok/);
		}
	});

	test('时钟拉伸结束后，独立电压探头和面板能解出完整温湿度、CRC 和末位 NACK', async () => {
		const sim = await start({}, await asset('thermal.bin'));
		try {
			sim.sensor.model.set('temperature', 30);
			const recorder = sim.recorder = new Recorder();
			recorder.begin([{ channel: 'GND', net: 'GND' }, { channel: 'D0', net: 'D' }, { channel: 'D1', net: 'C' }]);
			recorder.request(50);
			advance(sim, 50000);
			const segment = recorder.status().segment;
			assert.ok(segment.done && !segment.full && segment.count < 512);
			const { rows } = recorder.chunk(segment.id, 0);
			const frames = decode(rows, segment.end, { protocol: 'i2c', x: 1, y: 2, threshold: 1.65 });
			assert.deepEqual(frames.map(f => [f.label, f.data, f.check]), [
				['0x44 写 ACK', '2C 06', 'A A A'],
				['0x44 读 ACK', '6D B6 8D 73 33 01', 'A A A A A A N'],
			]);
		}
		finally {
			sim.engine.stop();
			sim.cpu.free();
		}
	});

	if (process.env.COSIM_STRETCH_BIN) {
		test('允许等待足够时间时钟拉伸成功，采集到超过 12 ms 的 SCL 低电平', async () => {
			const sim = await start({}, readFileSync(process.env.COSIM_STRETCH_BIN));
			advance(sim, 50000);
			assert.match(sim.uart, /CRC=ok/);
			assert.equal(sim.sensor.frames[0].writeHex, '2c 06');
			const scl = sim.sensor.edges.filter(e => e.pin === 6);
			assert.ok(scl.some((e, i) => e.level && i && Number(e.ns) - Number(scl[i - 1].ns) > 12e6));
		});
	}

	if (process.env.COSIM_STRESS) {
		test('连续仿真并重启，检查波形、固件、时间和日志上限', async (t) => {
			const sim = await start();
			advance(sim, 60000000);
			assert.ok(sim.sensor.reads > 500);
			assert.doesNotMatch(sim.uart, /CRC error|read failed/);
			assert.equal(sim.sensor.reads, sim.uart.match(/CRC=ok/g).length);
			assert.equal(sim.samples.length, 256);
			assert.equal(sim.console.lines.length, 512);
			t.diagnostic(JSON.stringify({ seconds: sim.cpu.cycles() / 160e6, reads: sim.sensor.reads, edges: sim.sensor.edgeCount, frames: sim.sensor.transactions, retained: sim.sensor.frames.length, logDropped: sim.console.dropped }));
			let firstStart;
			for (let i = 0; i < 10; i++) {
				const fresh = await start();
				advance(fresh, 50000, i % 2 ? 127 : 256);
				assert.match(fresh.uart, /CRC=ok/);
				assert.equal(fresh.sensor.reads, 1);
				firstStart ??= fresh.sensor.frames[0].simNs;
				assert.equal(fresh.sensor.frames[0].simNs, firstStart);
				fresh.engine.stop();
				fresh.cpu.free();
			}
		});
	}
}
