import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createAssetReader, createEnvironment, installPassives } from '../../kernel/sdk.ts';
import { hardware, installF103 } from '../../kernel/stm32f1/hal/index.ts';

const { device, target, backend } = hardware();
const instance = { uid: 'U1', profile: device.id };
// Minimal vector pair and a Thumb branch. No binary fixture or external toolchain needed.
function program() {
	const data = new Uint8Array(10);
	const v = new DataView(data.buffer);
	v.setUint32(0, 0x20005000, true);
	v.setUint32(4, 0x08000009, true);
	v.setUint16(8, 0xe7fe, true);
	return data;
}

test('独立装配不读取扩展、EDA 类型、传感器定义或工具链', async t => {
	const root = new URL('../../', import.meta.url);
	const tmp = mkdtempSync(join(tmpdir(), 'cosim-registry-'));
	t.after(() => rmSync(tmp, { recursive: true, force: true }));
	for (const dir of ['core/contracts/', 'core/registry/', 'kernel/', 'kernel/stm32/', 'kernel/stm32f1/', 'kernel/stm32f1/hal/', 'sensor-sdk/']) {
		const files = readdirSync(new URL(dir, root));
		for (const file of files.filter(n => dir === 'sensor-sdk/' ? n.endsWith('.mjs') : n.endsWith('.ts'))) {
			const url = new URL(dir + file, root);
			cpSync(url, join(tmp, dir, file));
		}
	}
	// Electrical pin contracts are independent of the sensor catalogue.
	for (const electrical of ['core/devices/analog-models.ts', 'core/devices/power.ts'])
		cpSync(new URL(electrical, root), join(tmp, electrical));
	const sdk = await import(pathToFileURL(join(tmp, 'kernel/sdk.ts')));
	const hal = await import(pathToFileURL(join(tmp, 'kernel/stm32f1/hal/index.ts')));
	const env = sdk.createEnvironment();
	sdk.installPassives(env);
	hal.installF103(env);
	assert.equal(env.definition('generic.resistor').category, 'resistor');
	assert.equal(env.definition('generic.buck').pins[4].role, 'SW');
	assert.equal(env.definition('xinglight.green').pins[0].role, 'K');
	assert.equal(env.definition('bzcn.tsa016').pins[2].role, 'B');
	assert.equal(env.targets.get(device.id).terminals.get('PA5'), 5);
	assert.equal(env.targets.get('st.stm32f103c8.virtual.v1').id, target.id);
	assert.throws(() => env.definition('sensirion.sht31-dis-b2'), /未注册/);
	assert.throws(() => sdk.legacyEnvironment.targets.get(device.id), /未安装/);
});

test('重复使用器件包时，目标、电源、引脚映射、引擎能力和注册顺序彼此隔离', () => {
	const a = createEnvironment(), b = createEnvironment();
	installF103(a);
	installPassives(a);
	assert.throws(() => b.targets.get(device.id), /未安装/);
	assert.throws(() => b.definition('generic.resistor'), /未注册/);
	assert.throws(() => b.processors.get(target.engine, target.id), /未安装/);
	installF103(b);
	const spec = a.targets.get(device.id);
	spec.power.length = 0;
	spec.terminals.clear();
	spec.extensions.length = 0;
	a.definition(device.id).pins.length = 0;
	a.describeEngine(target.engine).assets.length = 0;
	assert.deepEqual(b.targets.get(device.id).power, target.power);
	assert.equal(b.targets.get(device.id).terminals.get('PA5'), 5);
	assert.deepEqual(b.targets.get(device.id).extensions, ['.hex', '.bin']);
	assert.equal('thermal' in b.targets.get(device.id), false);
	assert.equal(a.definition(device.id).pins.length, 48);
	assert.equal(b.definition(device.id).pins.length, 48);
	assert.deepEqual(a.describeEngine(target.engine).assets, ['stm32f103.wasm']);
	assert.throws(() => installF103(a), /重复/);
});

test('装配出错不会留下半注册的模型、目标或引擎', () => {
	const env = createEnvironment();
	for (const [replacement, problem] of [
		[{ backend: { ...backend, api: 2 } }, /版本/],
		[{ backend: { ...backend, assets: ['../outside'] } }, /资源/],
		[{ backend: { ...backend, engine: { ...backend.engine, supports: () => false } } }, /不支持/],
		[{ target: { ...target, ground: [24] } }, /引脚/],
		[{ target: { ...target, terminals: new Map([['INVALID', 5]]) } }, /引脚/],
		[{ device: { ...device, pins: [...device.pins, device.pins[0]] } }, /重复/],
	]) {
		assert.throws(() => env.installProcessor({ device, target, backend, ...replacement }), problem);
		assert.throws(() => env.definition(device.id), /未注册/);
		assert.throws(() => env.targets.get(device.id), /未安装/);
		assert.equal(env.describeEngine(target.engine), undefined);
	}
	env.installProcessor(hardware());
	assert.equal(env.targets.get(device.id).engine, target.engine);
});

test('绑定和启动均核对 UID、主控型号、目标和镜像，兼容引擎只读自身声明的资源', async () => {
	const env = createEnvironment();
	env.installProcessor(hardware());
	const { targets } = env;
	const bad = program();
	bad[4] = 8;
	assert.throws(() => targets.bind(instance, 'bad.bin', bad), /复位向量/);
	for (const prefix of [0xe800, 0xf000, 0xf800]) {
		const partial = program();
		new DataView(partial.buffer).setUint16(8, prefix, true);
		assert.throws(() => targets.bind(instance, 'cut.bin', partial), /复位向量/);
	}
	assert.throws(() => targets.bind({ ...instance, uid: '' }, 'missing.bin', program()), /UID/);
	const ok = targets.bind(instance, 'user.bin', program());
	const forbid = () => assert.fail('不应读取引擎资源');
	for (const patch of [{ uid: 'U2' }, { profile: 'other' }, { target: 'esp32c3' }])
		await assert.rejects(targets.start(instance, { ...ok, ...patch }, forbid), /不匹配/);
	await assert.rejects(targets.start(instance, { ...ok, bytes: bad }, forbid), /复位向量/);
	await assert.rejects(targets.start(instance, { ...ok, bytes: new Uint8Array(65537) }, forbid), /过大/);
	await assert.rejects(targets.start(instance, ok, forbid, 'missing'), /未安装/);
	const engine = { ...backend.engine, id: 'test.read', boot: async (_target, _bytes, read) => read('other.bin') };
	env.installBackend(device.id, { ...backend, engine });
	await assert.rejects(targets.start(instance, ok, forbid, engine.id), /未声明/);
});

test('资源仅用逻辑 ID，读取前验证声明，返回独立且校验过的字节', async () => {
	const bytes = program();
	const record = { id: 'button.bin', sha256: createHash('sha256').update(bytes).digest('hex') };
	let calls = 0;
	const read = createAssetReader([record], async name => {
		calls++;
		assert.equal(name, 'button.bin');
		return bytes;
	});
	assert.throws(() => createAssetReader([record, record], read), /重复/);
	for (const id of ['../leak', '/tmp/file', 'C:\\x', 'https://example.invalid', 'a/b'])
		assert.throws(() => createAssetReader([{ ...record, id }], read), /无效/);
	await assert.rejects(read('other.bin'), /未声明/);
	assert.equal(calls, 0);
	const original = await read('button.bin');
	assert.deepEqual(original, bytes);
	bytes[0] = 255;
	assert.equal(original[0], 0);
	await assert.rejects(read('button.bin'), /SHA-256/);
	await assert.rejects(createAssetReader([record], async () => new Uint8Array())('button.bin'), /缺失/);
});
