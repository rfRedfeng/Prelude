import assert from 'node:assert/strict';

// Missing evidence must never count as a successful negative test.
export class Unverified extends Error {}

export function requireEvidence(condition, message) {
  if (!condition) throw new Unverified(message);
}

function near(a, b, field) {
  assert.ok(Math.abs(a - b) <= 1e-6, field + ' 有差异 ' + a + ' / ' + b);
}

function checkEvidence(spec, step, sample) {
  requireEvidence(Number.isFinite(sample?.us) && Number.isFinite(sample.mA), '缺少仿真时刻或 D1 电流');
  for (const name of Object.keys(spec.ports)) {
    const pin = sample.ports?.[name];
    requireEvidence(pin?.quality === 'valid' && typeof pin.level === 'boolean'
      && Number.isFinite(pin.volts) && Number.isFinite(pin.ma)
      && (pin.drive === null || Number.isFinite(pin.drive)), name + ' 缺少有效端口采样');
  }
  if ('read' in step) {
    requireEvidence(Number.isSafeInteger(sample.reads) && sample.reads >= 0, '缺少有效读取增量');
  }
  if ('bytes' in step) {
    requireEvidence(Array.isArray(sample.bytes) && sample.addresses?.length > 0, '缺少对端地址采样');
  }
  if ('read' in step || 'bytes' in step) {
    requireEvidence(Number.isSafeInteger(sample.errors) && sample.errors >= 0, '缺少 I²C1_ER 计数');
  }
}

function validate(spec, step, sample, us) {
  assert.equal(sample.us, us, '采样时刻错误');
  if (step.lit) {
    const [min, max] = spec.loadOhm === 1000 ? [1.20, 1.30] : [3.50, 3.53];
    assert.ok(min < sample.mA && sample.mA < max, 'D1 电流超出开区间 ' + sample.mA + ' mA');
  } else {
    assert.equal(sample.mA, 0, 'D1 未熄灭');
  }
  assert.equal(sample.ports.PA5.level, step.lit, 'PA5 灯控电平');
  assert.equal(sample.ports.PA5.drive, step.lit ? 3.3 : 0, 'PA5 驱动');
  if ('SW1' in step) {
    assert.equal(sample.ports.PA0.level, step.lit, 'PA0 按键电平');
    assert.equal(sample.ports.PA0.drive, null, 'PA0 应为输入');
  }
  if ('read' in step) {
    assert.equal(sample.reads > 0, step.read, 'SHT31 新增读数');
  }
  if ('bytes' in step) {
    assert.deepEqual(sample.addresses, [{ byte: 0xa4, matched: Number(spec.address) === 0x52 }], '地址与写位');
    assert.deepEqual(sample.bytes, step.bytes, '两端子对端收到的字节');
  }
  if ('read' in step || 'bytes' in step) {
    assert.equal(sample.errors > 0, step.error ?? false, 'I²C1_ER 新增中断');
  }
}

export function compare(spec, whole, split) {
  requireEvidence(spec.steps.length > 0 && whole?.length === spec.steps.length
    && split?.length === spec.steps.length, '观测点不完整');
  let us = 0;
  for (const [index, step] of spec.steps.entries()) {
    us += step.us;
    const a = whole[index], b = split[index];
    try {
      checkEvidence(spec, step, a);
      checkEvidence(spec, step, b);
      validate(spec, step, a, us);
      validate(spec, step, b, us);
      for (const key of ['reads', 'errors', 'bytes', 'addresses']) assert.deepEqual(a[key], b[key], key);
      near(a.mA, b.mA, 'D1 电流');
      for (const name of Object.keys(spec.ports)) {
        const x = a.ports[name], y = b.ports[name];
        assert.equal(x.level, y.level, name + ' 电平');
        assert.equal(x.drive, y.drive, name + ' 驱动');
        near(x.volts, y.volts, name + ' 电压');
        near(x.ma, y.ma, name + ' 电流');
      }
    } catch (error) {
      error.message = us + ' µs · ' + error.message;
      throw error;
    }
  }
}
