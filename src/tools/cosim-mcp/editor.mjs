import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

// Keep desktop access opt-in at process startup. The Python adapter owns the
// existing validation, firmware transfer and lazy connection to the EDA host.
export async function openEditor(version, { origin = 'mcp' } = {}) {
  const python = process.env.PRELUDE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const adapter = fileURLToPath(new URL('../eda-cosim-mcp/server.py', import.meta.url));
  const child = spawn(python, ['-B', adapter, '--stdio'], {
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
    env: { ...process.env, PRELUDE_ORIGIN: origin },
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  const replies = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  let failed = false;
  function abort() {
    failed = true;
    child.kill();
  }
  child.on('error', () => { failed = true; });
  child.stdin.on('error', abort);

  // serve() dispatches one line at a time. Never retry a failed page mutation.
  async function request(message) {
    if (failed || !child.stdin.writable) throw Error('图页适配器不可用');
    child.stdin.write(JSON.stringify(message) + '\n');
    const timer = setTimeout(abort, message.method === 'tools/call' ? 150000 : 15000);
    try {
      const line = await replies.next();
      if (line.done || failed) throw Error('图页连接已关闭');
      const reply = JSON.parse(line.value);
      if (reply.jsonrpc !== '2.0' || reply.id !== message.id || !(reply.result || reply.error))
        throw Error('图页应答与请求不匹配');
      return reply;
    } catch (e) {
      abort();
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  async function close() {
    child.stdin.end();
    const timer = setTimeout(abort, 4000);
    await closed;
    clearTimeout(timer);
  }
  try {
    const init = await request({ jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'prelude', version } } });
    if (init.result?.serverInfo?.version !== version) throw Error('图页适配器版本不一致');
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const list = await request({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const tools = list.result?.tools;
    if (!Array.isArray(tools) || !tools.length) throw Error('缺少图页工具清单');
    return { tools, request, close };
  } catch (e) {
    await close();
    throw Error('无法启用图页工具，请核对 Python 3.10+ 和 PRELUDE_PYTHON。' + e.message);
  }
}
