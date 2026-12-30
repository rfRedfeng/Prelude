#!/usr/bin/env node
import { capabilities, diagnostic, execute, load, validate } from './index.mjs';
import { runEda } from './eda.mjs';
import { fail } from './input.mjs';

export async function main([command, ...args]) {
  if (command === '--version' && !args.length) {
    const { version } = await import('./version.mjs');
    return { version };
  }
  if (command === 'capabilities' && !args.length) return capabilities();
  if (command === 'eda') {
    const [sub, ...rest] = args;
    return runEda(sub, rest);
  }
  if (!['validate', 'run', 'verify'].includes(command))
    fail('argument', 'command', '用法 cosim --version | capabilities | validate | run | verify | eda <subcommand>');
  const allowed = ['--circuit', '--assets', '--resources'];
  if (command !== 'validate') allowed.push('--case');
  if (command === 'verify') allowed.push('--out');
  const files = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i].slice(2), file = args[i + 1];
    if (!allowed.includes(args[i]) || Object.hasOwn(files, key) || !file || file.startsWith('--'))
      fail('argument', args[i], '参数未知、重复或缺少值');
    files[key] = file;
  }
  if (command !== 'validate' && !files.case) fail('argument', 'case', '缺少 --case');
  const data = await load(files);
  const options = { root: files.resources };
  if (command === 'verify') {
    const { verify, saveReport } = await import('../verification/index.mjs');
    const report = await verify(data, { ...options, origin: 'cli' });
    if (files.out) await saveReport(files.out, report);
    return report;
  }
  return command === 'run' ? execute(data, options) : validate(data, options);
}

if (import.meta.main) {
  try {
    const result = await main(process.argv.slice(2));
    console.log(JSON.stringify({ ok: !result.status || result.status === 'pass', ...result }));
    if (result.status) process.exitCode = { pass: 0, fail: 1, unverified: 2 }[result.status];
  } catch (error) {
    console.log(JSON.stringify({ ok: false, error: diagnostic(error) }));
    process.exitCode = 1;
  }
}
