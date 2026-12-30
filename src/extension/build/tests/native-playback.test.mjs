import assert from 'node:assert/strict';
import test from 'node:test';
import { NativePlayback } from '../../src/native-playback.ts';

function start() {
	const warnings = [];
	let now = 0;
	const link = new NativePlayback(text => warnings.push(text), () => now);
	const id = 'f'.repeat(32);
	const poll = (op = 'poll', seq, phase = 'stopped') => link.poll(id, op, phase, seq);
	assert.equal(link.request('startPrelude'), false);
	assert.equal(poll('attach').phase, 'stopped');
	return { link, poll, warnings, advance: ms => { now += ms; } };
}

test('未发出的开始可以取消，过时确认和断开后的指令没有动作', () => {
	const { link, poll } = start();
	assert.throws(() => poll('attach'));
	assert.throws(() => link.poll('e'.repeat(32), 'poll', 'stopped'));
	link.request('startPrelude');
	const startSeq = poll().seq;
	link.request('stopPrelude');
	assert.equal(poll('claim', startSeq).stale, true);
	assert.equal(poll().pending, false);
	poll('detach');
	assert.throws(() => poll('claim', startSeq));
});

test('同一请求只操作一次，开始后立即停止，迟到的开始触发停机', () => {
	const { link, poll } = start();
	link.request('startPrelude');
	assert.equal(poll('claim', poll().seq).action, 'SESSION_START');
	assert.throws(() => poll('claim', 1));
	link.request('stopPrelude');
	link.request('startPrelude');
	assert.equal(poll().action, undefined);
	link.observe('SESSION_START', 'running');
	assert.equal(poll('claim', 2, 'running').action, 'SESSION_STOP');
	link.observe('SESSION_STOP', 'stopped');
	assert.equal(poll().pending, false);
});

test('外部启动不回显，暂停与继续交错时只有一个在途请求，原生停止优先', () => {
	const { link, poll } = start();
	link.observe('SESSION_START', 'running');
	assert.equal(poll('poll', 0, 'running').action, undefined);
	link.request('pausePrelude');
	link.request('pausePrelude');
	assert.equal(poll('claim', 1, 'running').action, 'SESSION_PAUSE');
	link.request('resumePrelude');
	link.observe('SESSION_PAUSE', 'paused');
	assert.equal(poll('poll', 0, 'paused').action, 'SESSION_RESUME');
	link.observe('SESSION_STOP', 'stopped');
	assert.equal(poll('claim', 2).stale, true);
	assert.equal(poll().pending, false);
});

test('断线、过期操作及启动失败不会重试切换按钮', () => {
	const { link, poll, warnings, advance } = start();
	link.observe('SESSION_START', 'stopped');
	assert.equal(poll().action, 'SESSION_STOP');
	advance(2700);
	assert.throws(() => poll('claim', 1));
	advance(2400);
	assert.throws(() => poll());
	assert.equal(link.state, undefined);
	assert.equal(warnings.length, 1);
	poll('attach');
	advance(6100);
	assert.equal(link.request('startPrelude'), false);
	assert.equal(warnings.length, 2);
});
