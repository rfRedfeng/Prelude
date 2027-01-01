import { writeFile } from 'node:fs/promises';
import { openEditor } from '../tools/cosim-mcp/editor.mjs';
import { fail } from './input.mjs';
import { version } from './version.mjs';

const JSON_KEYS = new Set(['ops', 'bindings', 'remember', 'memory', 'analysis']);
const BOOL_KEYS = new Set(['paused']);
const NUM_KEYS = new Set(['us', 'ms', 'value', 'address', 'core', 'id', 'index']);

function parseValue(key, raw) {
  if (JSON_KEYS.has(key)) {
    try { return JSON.parse(raw); }
    catch { fail('invalid_json', key, `${key} 需要合法 JSON`); }
  }
  if (BOOL_KEYS.has(key)) {
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    fail('argument', key, `${key} 需要 true 或 false`);
  }
  if (NUM_KEYS.has(key)) {
    const n = Number(raw);
    if (!Number.isFinite(n)) fail('argument', key, `${key} 需要有效数字`);
    return n;
  }
  return raw;
}

function parseEdaArgs(subcommand, rest) {
  const name = 'cosim_' + subcommand.replaceAll('-', '_');
  if (rest.length === 2 && rest[0] === '--json') {
    let parsed;
    try { parsed = JSON.parse(rest[1]); }
    catch { fail('invalid_json', 'json', '--json 需要合法 JSON 对象'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      fail('argument', 'json', '--json 需要 JSON 对象');
    return { name, args: parsed };
  }
  const args = Object.create(null);
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i], raw = rest[i + 1];
    if (!flag?.startsWith('--') || raw === undefined)
      fail('argument', flag ?? 'args', '参数应为 --键 值 或 --json 对象');
    const key = flag.slice(2);
    if (Object.hasOwn(args, key))
      fail('argument', key, `重复参数 --${key}`);
    args[key] = parseValue(key, raw);
  }
  return { name, args };
}

// Only the local CLI accepts a destination. The adapter and the plugin never
// receive a file path for reports, including when --json supplies the request.
async function saveExport(file, format, result) {
  if (result?.format !== format || typeof result.content !== 'string' || !result.content)
    fail('eda_error', 'analysis', '插件未返回指定格式的报告');
  try {
    await writeFile(file, result.content, { flag: 'wx', mode: 0o600 });
  }
  catch (error) {
    fail('invalid_file', 'out', error.code === 'EEXIST' ? '报告文件已存在，请更换文件名' : '无法创建报告文件');
  }
  return { file, format, bytes: Buffer.byteLength(result.content) };
}

// Reuse the exact same desktop adapter as Prelude MCP (`origin: 'cli'`).
// Closing this process never stops an active run inside the EDA host.
export async function runEda(subcommand, rest, options = {}) {
  const commands = 'sessions|status|bindings|preflight|apply|firmware|sheet-preview|sheet-apply|start|pause|resume|stop|cancel-upload|close-page|advance|page-debug|input|result|open|capture|samples|analysis|place-thermal';
  if (!subcommand || subcommand === '--help')
    fail('argument', 'eda', `用法 cosim eda <${commands}> [--key value | --json {...}]`);
  if (!commands.split('|').includes(subcommand))
    fail('argument', subcommand, `未知原理图命令 ${subcommand}`);
  let output;
  if (subcommand === 'analysis') {
    const index = rest.findIndex((flag, i) => i % 2 === 0 && flag === '--out');
    if (index >= 0) {
      output = rest[index + 1];
      if (!output || output.startsWith('--'))
        fail('argument', 'out', '--out 需要本机报告文件名');
      rest = rest.toSpliced(index, 2);
      if (rest.some((flag, i) => i % 2 === 0 && flag === '--out'))
        fail('argument', 'out', '重复参数 --out');
    }
  }
  const { name, args } = parseEdaArgs(subcommand, rest);
  if (output && (args.analysis?.op !== 'export' || !['csv', 'json', 'html'].includes(args.analysis.format)
      || !output.toLowerCase().endsWith('.' + args.analysis.format)))
    fail('argument', 'out', '--out 只用于 export，请使用与 format 一致的扩展名');
  const editor = await (options.openEditor ?? openEditor)(version, { origin: 'cli' });
  try {
    if (!editor.tools.some(t => t.name === name))
      fail('argument', subcommand, `未知图页命令 ${subcommand}`);
    const reply = await editor.request({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    if (reply.error)
      throw Object.assign(new Error(reply.error.message || '图页命令执行失败'), { code: 'eda_error' });
    const result = reply.result;
    if (result?.isError) {
      const msg = result.content?.[0]?.text || '图页命令未成功';
      throw Object.assign(new Error(msg), { code: 'eda_error' });
    }
    const data = result?.structuredContent ?? JSON.parse(result?.content?.[0]?.text || '{}');
    if (output) return await saveExport(output, args.analysis.format, data);
    return Array.isArray(data) ? { items: data } : data;
  }
  finally {
    await editor.close();
  }
}
