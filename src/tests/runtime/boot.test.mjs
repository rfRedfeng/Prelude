import assert from 'node:assert/strict';
import test from 'node:test';
import { assembleCircuit } from '../../core/circuit/index.ts';
import button from '../../core/circuit/examples/button.json' with { type: 'json' };
import { createEnvironment, installPassives } from '../../core/registry/index.ts';
import { bootProcessors, freeProcessors, validateImages } from '../../core/runtime/boot.ts';
import { hardware } from '../../kernel/stm32f1/hal/index.ts';

// Stub only the CPU boot hook. Wiring, target inspection and engine selection are real.
function pair(boot) {
	const env = createEnvironment();
	installPassives(env);
	const pkg = hardware();
	const backend = { ...pkg.backend, engine: { ...pkg.backend.engine, boot } };
	env.installProcessor({ ...pkg, backend });
	const circuit = structuredClone(button);
	const first = circuit.parts.find(p => p.uid === 'U1');
	circuit.parts.push({ ...first, uid: 'U2', ref: 'IC2' });
	const { board } = assembleCircuit(circuit, env);
	const bytes = Uint8Array.of(0, 0x50, 0, 0x20, 9, 0, 0, 8, 0xfe, 0xe7);
	const images = new Map(board.controllers.map(({ part }) =>
		[part.uid, env.targets.bind(part, 'same.bin', bytes.slice())]));
	return { env, board, images, backend };
}

const forbidden = () => assert.fail('配置预检失败时不应启动处理器或读取资源');

test('镜像集合、所属实例和所有引擎在启动第一颗主控前检查', async () => {
	const { board, env, images } = pair(forbidden);
	assert.equal(validateImages(board, env, images), images.get('U1'));
	for (const bad of [
		new Map([['U1', images.get('U1')]]),
		new Map(images).set('U2', images.get('U1')),
		new Map(images).set('U2', { ...images.get('U2'), target: 'other' }),
	]) {
		await assert.rejects(bootProcessors(board, env, bad, forbidden), /IC2/);
	}
	await assert.rejects(bootProcessors(board, env, new Map(images).set('U3', images.get('U2')), forbidden), /主控集合/);
	await assert.rejects(bootProcessors(board, env, images, forbidden, new Map([['U3', 'unknown']])), /不属于/);
	await assert.rejects(bootProcessors(board, env, images, forbidden, new Map([['U2', 'unknown']])), /未安装/);
	const duplicate = { ...board, controllers: [board.controllers[0], board.controllers[0]] };
	await assert.rejects(bootProcessors(duplicate, env, images, forbidden), /UID/);
});

test('按 UID 选引擎和资源，异步引导中的外部映射更改不影响已选的批次', async () => {
	const released = [], requests = [];
	const engine = label => async (_target, _image, asset) => {
		const [n] = await asset('stm32f103.wasm');
		return { label, n, free: () => released.push(n) };
	};
	const { board, env, images, backend } = pair(engine('default'));
	env.installBackend(board.mcu.profile, { ...backend, engine: { ...backend.engine, id: 'second', boot: engine('other') } });
	const choices = new Map([['U2', 'second']]);
	const cpus = await bootProcessors(board, env, images, async (file, uid) => {
		requests.push([file, uid]);
		choices.clear();
		images.clear();
		return Uint8Array.of(uid === 'U1' ? 1 : 2);
	}, choices);
	assert.deepEqual(requests, [['stm32f103.wasm', 'U1'], ['stm32f103.wasm', 'U2']]);
	assert.deepEqual([...cpus.values()].map(cpu => [cpu.label, cpu.n]), [['default', 1], ['other', 2]]);
	// A subsequent engine constructor can fail before taking ownership.
	freeProcessors(cpus);
	freeProcessors(cpus);
	assert.deepEqual(released, [1, 2]);
	assert.equal(cpus.size, 0);
});

test('第二颗主控资源读取失败、镜像受损，均释放已启动实例', async () => {
	let freed = 0;
	const { board, env, images } = pair(async (_target, _image, asset) => {
		await asset('stm32f103.wasm');
		return { free: () => freed++ };
	});
	const read = async (_file, uid) => {
		if (uid === 'U2') throw Error('U2 资源缺失');
		return Uint8Array.of(1);
	};
	await assert.rejects(bootProcessors(board, env, images, read), /U2 资源缺失/);
	assert.equal(freed, 1);
	images.get('U2').bytes[4] = 8;
	await assert.rejects(bootProcessors(board, env, images, read), /复位向量/);
	assert.equal(freed, 2);
});

test('同一对象不能代表两颗主控，即使释放失败也尝试清理其余实例', async () => {
	let calls = 0;
	const shared = { free() { calls++; } };
	const { board, env, images } = pair(async () => shared);
	await assert.rejects(bootProcessors(board, env, images, forbidden), /独立/);
	assert.equal(calls, 1);
	const cpus = new Map([['a', { free() { throw Error('release'); } }], ['b', shared]]);
	assert.throws(() => freeProcessors(cpus), /释放失败/);
	assert.equal(calls, 2);
	assert.equal(cpus.size, 0);
});
