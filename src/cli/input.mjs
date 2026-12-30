import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAssetReader } from '../core/api/index.ts';

export const defaultRoot = fileURLToPath(new URL('../lab/stm32-f1/', import.meta.url));

export function fail(code, path, message) {
  throw Object.assign(new Error(message), { code, path });
}

export function diagnostic(error) {
  return { code: error.code ?? 'runtime_error', path: error.path, message: error.message ?? String(error) };
}

// Only the caller supplies file paths. Parsed JSON is always treated as data.
export async function load(files) {
  const data = {};
  for (const key of ['circuit', 'assets', 'case']) {
    if (key === 'case' && files.case === undefined) continue;
    if (typeof files[key] !== 'string' || !files[key]) fail('argument', key, '缺少 --' + key);
    let file;
    try {
      file = await open(files[key], constants.O_RDONLY | constants.O_NONBLOCK);
      if (!(await file.stat()).isFile()) throw Error('需要普通 JSON 文件');
      data[key] = JSON.parse(await file.readFile('utf8'));
    } catch (error) {
      if (error instanceof SyntaxError) fail('invalid_json', key, '无法解析 JSON');
      fail('invalid_file', key, '无法读取 JSON 文件');
    } finally {
      await file?.close();
    }
  }
  return data;
}

function fields(value, path, required, optional = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('format', path, '应为对象');
  for (const key of required)
    if (!Object.hasOwn(value, key)) fail('format', path + '.' + key, '缺少必填字段');
  for (const key of Object.keys(value))
    if (!required.includes(key) && !optional.includes(key)) fail('format', path + '.' + key, '未知字段');
}

function text(value, path) {
  if (typeof value !== 'string' || !value.trim()) fail('format', path, '应为非空字符串');
}

export function validateSteps(scenario) {
  fields(scenario, 'case', ['version', 'steps']);
  if (scenario.version !== 1 || !Array.isArray(scenario.steps) || !scenario.steps.length)
    fail('format', 'case', '需要版本 1 和非空的步骤数组');
  let time = 0;
  return scenario.steps.map((step, i) => {
    const path = 'case.steps[' + i + ']';
    fields(step, path, ['us'], ['inputs', 'memory']);
    if (step.memory !== undefined) {
      if (!Array.isArray(step.memory) || step.memory.length > 64) fail('format', path, '最多 64 个内存位置');
      for (const [j, read] of step.memory.entries()) {
        const at = path + '.memory[' + j + ']';
        fields(read, at, ['uid', 'address', 'bytes']);
        text(read.uid, at + '.uid');
        if (![1, 2, 4].includes(read.bytes) || !Number.isSafeInteger(read.address)
          || read.address < 0 || read.address + read.bytes > 2 ** 32) fail('format', at, '内存观测地址或长度无效');
      }
    }
    if (!Number.isSafeInteger(step.us) || step.us <= 0 || !Number.isSafeInteger(time + step.us))
      fail('time', path + '.us', '步长必须为正整数微秒且累计时间不能溢出');
    time += step.us;
    const inputs = step.inputs === undefined ? [] : step.inputs;
    if (!Array.isArray(inputs)) fail('format', path + '.inputs', '激励应为数组');
    for (const [j, input] of inputs.entries()) {
      const at = path + '.inputs[' + j + ']';
      fields(input, at, ['uid', 'name', 'value']);
      text(input.uid, at + '.uid');
      text(input.name, at + '.name');
      if (!(typeof input.value === 'boolean' || typeof input.value === 'string' || Number.isFinite(input.value)))
        fail('format', at + '.value', '激励值应为布尔、字符串或有限数值');
    }
    return { timeUs: time, inputs, ...(step.memory && { memory: step.memory }) };
  });
}

// Use plain filenames or the fixed HAL subdirectory. Never follow a link inside
// the resource directory, including one replacing the HAL directory itself.
async function readApproved(root, id) {
  const at = 'assets.resources.' + id;
  for (const subdir of ['', 'hal']) {
    let handle;
    try {
      const base = await realpath(resolve(root));
      const dir = join(base, subdir);
      if (subdir && !(await lstat(dir)).isDirectory())
        fail('unsafe_asset', at, '资源子目录无效或为符号链接');
      const path = join(dir, id);
      const stat = await lstat(path);
      if (!stat.isFile() || await realpath(path) !== path)
        fail('unsafe_asset', at, '只允许资源目录内的普通文件');
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino)
        fail('unsafe_asset', at, '资源在加载过程中发生变化');
      return await handle.readFile();
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      if (error.code === 'unsafe_asset') throw error;
      fail('asset_io', at, '无法只读打开资源 ' + id);
    } finally {
      await handle?.close();
    }
  }
  fail('missing_asset', at, '未找到资源 ' + id);
}

export function experiment({ circuit, assets }, root = defaultRoot) {
  fields(assets, 'assets', ['version', 'firmware', 'resources']);
  if (assets.version !== 1 || !Array.isArray(assets.firmware) || !Array.isArray(assets.resources))
    fail('format', 'assets', '需要版本 1 的固件绑定与资源清单');
  for (const [i, row] of assets.firmware.entries()) {
    const at = 'assets.firmware[' + i + ']';
    const keys = ['uid', 'target', 'engine', 'asset'];
    fields(row, at, keys);
    for (const key of keys) text(row[key], at + '.' + key);
    if (!/\.(?:bin|hex)$/i.test(row.asset)) fail('format', at + '.asset', '主控固件需使用 .bin 或 STM32 .hex 资源标识');
  }
  for (const [i, entry] of assets.resources.entries()) {
    const at = 'assets.resources[' + i + ']';
    fields(entry, at, ['id', 'sha256']);
    text(entry.id, at + '.id');
    if (!/\.(bin|hex|rom|wasm)$/i.test(entry.id)) fail('format', at + '.id', '不支持的资源类型');
  }
  let verified;
  try {
    verified = createAssetReader(assets.resources, id => readApproved(root, id));
  } catch (error) {
    fail('format', 'assets.resources', error.message);
  }
  const ids = new Set(assets.resources.map(r => r.id));
  for (const [i, binding] of assets.firmware.entries()) {
    if (!ids.has(binding.asset))
      fail('missing_asset', 'assets.firmware[' + i + '].asset', '未声明的固件 ' + binding.asset);
  }
  async function asset(id) {
    if (!ids.has(id)) fail('missing_asset', 'assets.resources', '未声明的资源 ' + id);
    try { return await verified(id); }
    catch (error) {
      if (error.code) throw error;
      fail('asset_integrity', 'assets.resources.' + id, error.message);
    }
  }
  return { circuit, firmware: assets.firmware, asset };
}
