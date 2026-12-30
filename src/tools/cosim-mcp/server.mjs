import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import { createTools, catalog } from './tools.mjs';

// Synchronized by tools/version.py without loading the editor manifest.
const VERSION = '1.0.0';
const versions = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];
const maxLine = 1024 * 1024;
const error = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const object = value => !!value && typeof value === 'object' && !Array.isArray(value);

// Frame by bytes so a split UTF-8 code point is harmless. Discard an oversized
// request through the next LF without letting the line buffer grow.
async function* lines(input) {
  const buffer = Buffer.alloc(maxLine);
  let size = 0;
  for await (const chunk of input) {
    let start = 0;
    while (start < chunk.length) {
      const lf = chunk.indexOf(10, start);
      const end = lf < 0 ? chunk.length : lf;
      if (size + end - start <= maxLine) chunk.copy(buffer, size, start, end);
      size += end - start;
      if (lf < 0) break;
      yield size > maxLine ? null : buffer.toString('utf8', 0, size);
      size = 0;
      start = lf + 1;
    }
  }
  if (size) yield size > maxLine ? null : buffer.toString('utf8', 0, size);
}

export async function serve(input, output, options) {
  const call = createTools(options);
  let initialized = false;
  async function dispatch(line) {
    if (line === null) return error(null, -32600, 'Request exceeds 1 MiB');
    let request;
    try { request = JSON.parse(line); }
    catch { return error(null, -32700, 'Parse error'); }
    if (!object(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string')
      return error(null, -32600, 'Invalid request');
    if (!Object.hasOwn(request, 'id')) return; // Includes notifications/initialized.
    const { id, method, params = {} } = request;
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) return error(null, -32600, 'Invalid ID');
    if (!object(params)) return error(id, -32602, 'Invalid params');
    let result;
    if (method === 'initialize') {
      initialized = true;
      result = {
        protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions.at(-1),
        capabilities: { tools: {} }, serverInfo: { name: 'cosim', version: VERSION },
      };
    } else if (method === 'ping') result = {};
    else if (!initialized) return error(id, -32002, 'Initialize first');
    else if (method === 'tools/list') result = { tools: catalog };
    else if (method === 'tools/call') {
      if (!catalog.some(tool => tool.name === params.name)) return error(id, -32602, 'Unknown tool');
      result = await call(params.name, params.arguments === undefined ? {} : params.arguments);
    } else return error(id, -32601, 'Method not found');
    return { jsonrpc: '2.0', id, result };
  }
  try {
    for await (const line of lines(input)) {
      const response = await dispatch(line);
      if (response && !output.write(JSON.stringify(response) + '\n')) await once(output, 'drain');
    }
  } finally {
    call.close();
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length && !(args.length === 2 && args[0] === '--resources' && args[1].trim())) {
    console.error('Usage: node tools/cosim-mcp/server.mjs [--resources DIR]');
    process.exitCode = 2;
  } else {
    const input = createReadStream(null, { fd: 0, autoClose: false });
    const output = createWriteStream(null, { fd: 1, autoClose: false });
    await serve(input, output, { root: args[1] });
    output.end();
  }
}
