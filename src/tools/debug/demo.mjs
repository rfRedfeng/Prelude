// A real stdio client. Run from any directory with Node.js 24, no npm install.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const resources = join(root, 'lab/debug-engines');
const families = JSON.parse(readFileSync(join(resources, 'families.json'), 'utf8'));
const machines = JSON.parse(readFileSync(join(resources, 'machines.json'), 'utf8'));
const input = (process.argv[2] || 's3').toLowerCase().replace(/^stm32/, '').replace(/^esp32-?(.+)$/, '$1');
const aliases = new Map([['esp32', 'classic'], ['f103c8', 'f103'], ['f429ig', 'f429']]);
const target = aliases.get(input) ?? input;
const family = Object.hasOwn(families, target);
const machine = Object.hasOwn(machines, target) && machines[target];
if (!machine && !family && !['c3', 's3', 'f103', 'f429', 'dual'].includes(target))
  throw Error('未适配的目标。可用 f411ce、stm32f103cb、esp32、esp32-c6、s3 等，完整列表见 型号清单.md');
const load = suffix => JSON.parse(readFileSync(join(resources, target + suffix + '.json'), 'utf8'));
const data = { circuit: load(''), assets: load('.assets') };
const child = spawn(process.execPath, [join(root, 'tools/cosim-mcp/server.mjs'), '--resources', resources],
  { stdio: ['pipe', 'pipe', 'inherit'], timeout: 30000 });
const closed = once(child, 'close');
const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
let id = 0;
async function send(method, params = {}) {
  const notification = method.startsWith('notifications/');
  const request = { jsonrpc: '2.0', method, params, id: notification ? undefined : ++id };
  child.stdin.write(JSON.stringify(request) + '\n');
  if (notification) return;
  const line = await replies.next();
  if (line.done) throw Error('MCP 连接已关闭');
  const response = JSON.parse(line.value);
  if (response.id !== id || response.error) throw Error(JSON.stringify(response.error ?? response.id));
  return response.result;
}
async function call(name, args) {
  const result = await send('tools/call', { name: 'cosim_debug_' + name, arguments: args });
  if (result.isError) throw Error(result.structuredContent.error.message);
  return result.structuredContent;
}
const hex = n => '0x' + n.toString(16).toUpperCase().padStart(8, '0');
function print({ uid, timeUs, debug: d }) {
  console.log(uid, '核', d.core, timeUs, 'µs', d.state, 'PC', hex(d.pc), 'SP', hex(d.registers.SP), '已执行', d.retired);
}

try {
  await send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'prelude-demo', version: '1' } });
  await send('notifications/initialized');
  const { sessionId, controllers } = await call('start', data);
  const session = { sessionId };
  const primary = { sessionId, uid: controllers[0].uid };
  for (const { uid, architecture, debug } of controllers) {
    console.log(architecture, debug.coreCount, '核', 'RAM', hex(debug.ram.start));
    for (let core = 0; core < debug.coreCount; core++) print(await call('inspect', { sessionId, uid, core }));
  }
  print(await call('step', primary));
  if (target === 'cube-thermal') {
    for (const [value, timeUs] of [[30,100000],[29,125000],[28,150000]]) {
      await call('input', {sessionId, input:{uid:'U2',name:'temperature',value}});
      await call('advance', {sessionId, timeUs});
      const sample = await call('inspect', primary);
      const last = sample.uart.trim().split('\n').filter(line => line.includes('SHT31')).at(-1);
      console.log(last?.trim(), 'PA5', sample.ports[5].volts.toFixed(3), 'V',
        'D1', sample.currentsMA.D1.toFixed(3), 'mA', 'SHT31 读取', sample.devices.U2.reads,
        'OLED 写入', sample.devices.U3.writes, 'bytes');
      if (!last?.includes('T=' + value + '.00') || (sample.currentsMA.D1 > 1) !== (value !== 28))
        throw Error('温度回差核验失败');
    }
  } else if (machine) {
    const esp = target.endsWith('-gpio');
    const f411 = target === 'cube-f411ve';
    const sequence = esp ? [55000,65000,75000] : f411 ? [31000,62000,93000] :
      target === 'cube-tim3' ? [1200,1500,2200] : target.startsWith('cube-') ? [4000,8000,12000] : [100,200,300];
    for (const timeUs of sequence) {
      const value = timeUs === sequence[1];
      await call('input', { sessionId, input:{uid:'SW1',name:'closed',value} });
      await call('advance', {sessionId, timeUs});
      const sample = await call('inspect', primary);
      print(sample);
      const hz = sample.debug.registers.HCLK;
      console.log(hz ? hz / 1e6 + ' MHz' : machine.target, 'SW1', value ? '闭合' : '断开',
        machine.output, 'D1', sample.currentsMA.D1.toFixed(3), 'mA');
      const line = sample.uart?.trim().split('\n').at(-1);
      if (line) console.log(line);
    }
  } else if (target === 's3') {
    print(await call('run_to', { ...primary, address: 0x40000457 }));
    await call('advance', { sessionId, timeUs: 10000 });
    for (const core of [0, 1]) print(await call('inspect', { ...primary, core }));
    print(await call('step', { ...primary, core: 1 }));
  }
  if (family && target.startsWith('f')) {
    for (const [value, timeUs] of [[false, 20], [true, 40], [false, 60]]) {
      await call('input', { sessionId, input: { uid: 'SW1', name: 'closed', value } });
      await call('advance', { sessionId, timeUs });
      const { debug, currentsMA } = await call('inspect', primary);
      console.log(timeUs, 'µs', 'SW1', value ? '闭合' : '断开',
        'PA0', debug.registers['GPIOA.IDR'] & 1, 'PA5', (debug.registers['GPIOA.ODR'] >>> 5) & 1,
        'D1', currentsMA.D1.toFixed(3), 'mA');
    }
  } else if (family) {
    await call('advance', { sessionId, timeUs: 55000 });
    for (let core = 0; core < controllers[0].debug.coreCount; core++) {
      const sample = await call('inspect', { ...primary, core });
      print(sample);
      if (!core) {
        if (!sample.uart.includes('Hello world')) throw Error('UART0 尚未输出预期内容');
        console.log('UART0 · Hello world');
      }
    }
  } else if (target === 'dual') print(await call('inspect', { sessionId, uid: controllers[1].uid }));
  else if (target === 'f429') {
    print(await call('run_to', { ...primary, address: 0x08000066 }));
    const snapshot = await call('inspect', { ...primary, address: 0x20000040, length: 4 });
    console.log('SRAM', hex(snapshot.debug.memory.address), snapshot.debug.memory.bytes);
    console.log('SVC · IPSR', (await call('step', primary)).debug.registers.IPSR);
  } else if (!machine) {
    let timeUs = 0;
    for (const value of [30, 29, 28]) {
      await call('input', { sessionId, input: { uid: 'U2', name: 'temperature', value } });
      timeUs += 200000;
      await call('advance', { sessionId, timeUs });
      const sample = await call('inspect', primary);
      const current = sample.currentsMA.D1;
      console.log(value, '°C', timeUs, 'µs', 'D1', current.toFixed(3), 'mA', current > 1 ? '亮' : '灭');
    }
  }
  await call('stop', session);
} finally {
  child.stdin.end();
  const [code] = await closed;
  if (code !== 0) process.exitCode = 1;
}
