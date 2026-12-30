// No execution, I/O or guessing intent. Only observed data may satisfy a check.
import { legacyStepReason } from './legacy-v1.mjs';

const own = (object, key) => object && Object.hasOwn(object, key) ? object[key] : undefined;
const whole = n => Number.isSafeInteger(n) && n >= 0;
const statusOf = rows => rows.some(row => row.status === 'fail') ? 'fail'
  : rows.length && rows.every(row => row.status === 'pass') ? 'pass' : 'unverified';

function requireCase(condition, path) {
  if (!condition) throw Object.assign(new Error('验收条件无效 · ' + path), { code: 'case_format', path });
}

function fields(value, allowed, path) {
  requireCase(value && typeof value === 'object' && !Array.isArray(value), path);
  for (const key of Object.keys(value)) requireCase(allowed.includes(key), path + '.' + key);
}

function validateCheck(rule, path) {
  const { kind, uid } = rule ?? {};
  requireCase(typeof uid === 'string' && uid.trim(), path + '.uid');
  const allowed = ['kind', 'uid'];
  if (kind === 'port') {
    fields(rule, [...allowed, 'io', 'level'], path);
    requireCase(whole(rule.io) && typeof rule.level === 'boolean', path);
    return;
  }
  if (kind === 'uart') {
    fields(rule, [...allowed, 'equals'], path);
    requireCase(typeof rule.equals === 'string', path);
    return;
  }
  if (kind === 'display') {
    requireCase(['pixel', 'line', 'on', 'backlight'].includes(rule.field), path + '.field');
    const position = rule.field === 'pixel' ? ['x', 'y'] : rule.field === 'line' ? ['row'] : [];
    fields(rule, [...allowed, 'field', 'equals', ...position], path);
    for (const key of position) requireCase(Number.isSafeInteger(rule[key]), path + '.' + key);
    requireCase(typeof rule.equals === (rule.field === 'line' ? 'string' : 'boolean'), path + '.equals');
    return;
  }
  requireCase(['pin', 'branch', 'current', 'reads', 'interrupts', 'register', 'memory'].includes(kind), path + '.kind');
  if (kind === 'pin') {
    requireCase(whole(rule.io), path + '.io');
    requireCase(['volts', 'ma'].includes(rule.field), path + '.field');
    allowed.push('io', 'field');
  }
  if (kind === 'branch') {
    requireCase(['drop', 'ma', 'mw'].includes(rule.field), path + '.field');
    if ('path' in rule) requireCase(typeof rule.path === 'string' && rule.path.trim(), path + '.path');
    allowed.push('path', 'field');
  }
  if (kind === 'register') {
    requireCase(typeof rule.name === 'string' && /^[A-Za-z][A-Za-z0-9_.]{0,63}$/.test(rule.name), path + '.name');
    allowed.push('name');
  }
  if (kind === 'memory') {
    requireCase([1, 2, 4].includes(rule.bytes) && whole(rule.address) && rule.address + rule.bytes <= 2 ** 32, path);
    allowed.push('address', 'bytes');
  }
  if (kind === 'interrupts') {
    requireCase(whole(rule.irq) || rule.irq === -1 || rule.irq === -5, path + '.irq');
    allowed.push('irq');
  }
  const numeric = ['pin', 'branch', 'current', 'register'].includes(kind) ? Number.isFinite : whole;
  if ('equals' in rule) {
    fields(rule, [...allowed, 'equals'], path);
    requireCase(numeric(rule.equals), path);
  } else {
    fields(rule, [...allowed, 'min', 'max'], path);
    requireCase(numeric(rule.min) && (rule.max === undefined || (numeric(rule.max) && rule.min < rule.max)), path);
  }
}

// Case versions describe the interpretation of observations. The executor
// always receives the same v1 timing, stimuli and optional memory requests.
export function policyFor(scenario) {
  requireCase(scenario.version === 1 || scenario.version === 2, 'case.version');
  if (scenario.version === 2) {
    requireCase(scenario.policy === undefined || scenario.policy === 'explicit', 'case.policy');
    return 'explicit';
  }
  requireCase(scenario.policy === undefined || ['explicit', 'legacy-v1'].includes(scenario.policy), 'case.policy');
  return scenario.policy ?? 'legacy-v1';
}

export function plan(scenario) {
  fields(scenario, ['version', 'name', 'policy', 'steps'], 'case');
  policyFor(scenario);
  requireCase(typeof scenario.name === 'string' && scenario.name.trim(), 'case.name');
  requireCase(Array.isArray(scenario.steps) && scenario.steps.length > 0, 'case.steps');
  const steps = scenario.steps.map((step, i) => {
    const path = 'case.steps[' + i + ']';
    fields(step, ['us', 'inputs', 'checks'], path);
    requireCase(Array.isArray(step.checks) && step.checks.length, path + '.checks');
    step.checks.forEach((rule, j) => validateCheck(rule, path + '.checks[' + j + ']'));
    const memory = step.checks.filter(c => c.kind === 'memory').map(({ uid, address, bytes }) => ({ uid, address, bytes }));
    return { us: step.us, inputs: step.inputs ?? [], ...(memory.length && { memory }) };
  });
  return { version: 1, steps };
}

function count(sample, rule) {
  if (rule.kind === 'reads') return own(sample?.devices, rule.uid)?.reads;
  const counts = own(sample?.controllers, rule.uid)?.interrupts;
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) return undefined;
  return own(counts, rule.irq);
}

// A display check addresses one physical module at the sample time. No bus
// address, part number, glyph dimensions or firmware layout is assumed.
function displayObservation(rule, sample) {
  const frames = sample?.displays;
  const matches = Array.isArray(frames) ? frames.filter(d => d?.uid === rule.uid) : [];
  if (matches.length !== 1) return { reason: '缺少显示帧或同一器件有多帧' };
  const { width, height, pixels, lines, on, backlight, warnings } = matches[0];
  const incomplete = { reason: '显示帧尺寸、开屏状态或像素数据无效' };
  if (!whole(width) || !width || !whole(height) || !height || typeof on !== 'boolean') return incomplete;
  const stride = Math.ceil(width / 8);
  if (!Array.isArray(pixels) || pixels.length !== stride * height) return incomplete;
  for (const byte of pixels) {
    if (!whole(byte) || byte > 255 || (!on && byte !== 0)) return incomplete;
  }
  if (rule.field === 'on') return { actual: on };
  if (rule.field === 'backlight')
    return typeof backlight === 'boolean' ? { actual: backlight } : { reason: '缺少背光状态' };
  if (warnings !== undefined && (!Array.isArray(warnings) || warnings.length))
    return { reason: '显示帧含未建模行为或解码警告' };
  if (rule.field === 'pixel') {
    const { x, y } = rule;
    if (!whole(x) || x >= width || !whole(y) || y >= height) return { reason: '像素坐标超出显示范围' };
    return { actual: !!(pixels[y * stride + Math.floor(x / 8)] & (128 >> (x % 8))) };
  }
  if (!on) return { reason: '关屏时无法确认可见字符' };
  if (!Array.isArray(lines) || !whole(rule.row) || rule.row >= lines.length)
    return { reason: '缺少字符行或行号超出显示范围' };
  for (const line of lines) {
    if (typeof line !== 'string' || !line.length || line.length !== lines[0].length)
      return { reason: '字符行不完整' };
  }
  return { actual: lines[rule.row] };
}

function measure(rule, prior, sample) {
  const cpu = own(sample?.controllers, rule.uid);
  if (rule.kind === 'pin') {
    const pin = own(cpu?.ports, rule.io);
    // A voltage between digital thresholds is still a measured analog value.
    if (!['valid', 'transition'].includes(pin?.quality) || !Number.isFinite(pin.volts)) return undefined;
    return Number.isFinite(pin[rule.field]) ? pin[rule.field] : undefined;
  }
  if (rule.kind === 'branch') {
    const rows = [...(sample?.branches ?? []), ...(sample?.loads ?? [])].filter(row =>
      row?.uid === rule.uid && (rule.path === undefined || row.path === rule.path));
    // Never silently pick the first leg of a multi-terminal component.
    if (rows.length !== 1 || !Number.isFinite(rows[0].drop)) return undefined;
    if (rule.field !== 'drop' && !Number.isFinite(rows[0].ma)) return undefined;
    const value = rows[0][rule.field];
    return Number.isFinite(value) ? value : undefined;
  }
  if (rule.kind === 'register') {
    const value = own(cpu?.registers, rule.name);
    return Number.isFinite(value) ? value : undefined;
  }
  if (rule.kind === 'uart') {
    return cpu?.uartDropped === 0 && typeof cpu.uart === 'string' && (cpu.uart.length > 0 || cpu.uartObserved === true)
      ? cpu.uart : undefined;
  }
  if (rule.kind === 'memory') {
    const row = sample?.memory?.find(r => r.uid === rule.uid && r.address === rule.address && r.bytes === rule.bytes);
    return whole(row?.value) && row.value < 256 ** rule.bytes ? row.value : undefined;
  }
  if (rule.kind === 'current') {
    const row = sample?.branches?.find(x => x.uid === rule.uid);
    if (!Number.isFinite(row?.drop)) return undefined;
    const current = own(sample?.currentsMA, rule.uid);
    return Number.isFinite(current) ? current : undefined;
  }
  if (rule.kind === 'port') {
    const pin = own(own(sample?.controllers, rule.uid)?.ports, rule.io);
    return pin?.quality === 'valid' && Number.isFinite(pin.volts) && typeof pin.level === 'boolean'
      ? pin.level : undefined;
  }
  const start = count(prior, rule), end = count(sample, rule);
  return whole(start) && whole(end) && end >= start ? end - start : undefined;
}

function matches(rule, actual) {
  if (rule.kind === 'port') return actual === rule.level;
  if ('equals' in rule) return actual === rule.equals;
  if (rule.kind === 'current') return actual > rule.min && (rule.max === undefined || actual < rule.max);
  return actual >= rule.min && (rule.max === undefined || actual <= rule.max);
}

export function evaluate(scenario, evidence, { errorInterrupts = {} } = {}) {
  plan(scenario);
  const policy = policyFor(scenario);
  const { initial, samples, stopped } = evidence;
  let timeUs = 0;
  const steps = scenario.steps.map(({ us, checks, inputs = [] }, step) => {
    const prior = step ? samples?.[step - 1] : initial;
    const sample = samples?.[step];
    const from = timeUs;
    timeUs += us;
    let reason;
    if (!whole(us) || !us || !whole(timeUs) || prior?.timeUs !== from || sample?.timeUs !== timeUs)
      reason = '观测时刻缺失或与计划不一致';
    else if (sample.omitted?.length) reason = '电路含未建模器件';
    else if (policy === 'legacy-v1') reason = legacyStepReason(inputs, checks, errorInterrupts);
    const rows = checks.map(rule => {
      const { kind, uid, io, irq, name, address, bytes, field, path, x, y, row, ...expected } = rule;
      const observation = reason ? { reason } : kind === 'display'
        ? displayObservation(rule, sample) : { actual: measure(rule, prior, sample) };
      const { actual } = observation;
      const position = field === 'pixel' ? { x, y } : field === 'line' ? { row } : {};
      const result = { step, timeUs, kind, uid, io, irq, name, address, bytes, field, path, ...position, expected, actual: actual ?? null };
      if (actual === undefined) return { ...result, status: 'unverified', reason: observation.reason ?? '缺少有效观测' };
      return { ...result, status: matches(rule, actual) ? 'pass' : 'fail' };
    });
    return { timeUs, inputs, checks: rows, status: statusOf(rows) };
  });
  const firstDifference = steps.flatMap(s => s.checks).find(c => c.status !== 'pass') ?? null;
  const complete = stopped === true && samples?.length === steps.length;
  return { status: complete ? statusOf(steps) : 'unverified', stopped: stopped === true, steps, firstDifference,
    ...(!complete && { reason: '缺少完整采样或停机确认' }) };
}
