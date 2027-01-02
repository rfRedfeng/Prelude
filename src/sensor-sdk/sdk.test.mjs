import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validate, bench, schema, rtu, standardRegistry } from './index.mjs';
import { diagram, plan, identify } from './diagram.mjs';

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const sample = (name) => read('./examples/' + name + '.json');
const cases = ['i2c', 'spi', 'modbus-rtu', 'rs485', '1-wire', 'single-wire'];
test('生成的 JSON Schema 与交付件一致', () => assert.deepEqual(schema, read('./sensor.schema.json')));
test('串口 MQTT 绑定要求供电、收发双端和驱动，协议只接受相同串口参数', () => {
  const def = sample('mqtt-uart.binding');
  const uart = standardRegistry().get('protocol', 'uart');
  assert.deepEqual(validate(def).ports, ['RX', 'TX']);
  assert.throws(() => bench(def), /宿主提供/);
  const data = { ...def.bus, request: [65, 84, 13, 10] };
  assert.deepEqual(uart.decode(def.bus, data), data.request);
  assert.equal(uart.decode(def.bus, { ...data, baud: 9600 }), null);
  assert.equal(uart.decode(def.bus, { ...data, format: '8N2' }), null);
  for (const pin of def.pins)
    assert.throws(() => validate({ ...def, pins: def.pins.filter((p) => p !== pin) }), /缺少端口/);
  assert.throws(() => validate({ ...def, bus: { kind: 'pins' } }), /UART/);
});
for (const name of cases)
  test(name + ' 事务、输入、路由错误', () => {
    const def = sample(name),
      step = sample(name + '.steps').steps[0];
    const run = bench(def);
    const expected = (bytes) => (name === 'modbus-rtu' ? rtu([1, 4, 2, ...bytes]) : bytes);
    assert.deepEqual(run.transact(step).reply, expected([8, 202]));
    run.set('temperature', 30.5);
    assert.deepEqual(run.transact(step).reply, expected([11, 234]));
    run.set('temperature', -1);
    assert.deepEqual(run.transact(step).reply, expected([255, 156]));
    assert.throws(() => run.set('temperature', 200));
    const bad = {
      i2c: { address: 74 },
      spi: { mode: 1 },
      rs485: { baud: 2400 },
      '1-wire': { rom: '0000000000000000' },
      'single-wire': { profile: 'wrong' },
      'modbus-rtu': { request: rtu([2, 4, 0, 0, 0, 1]) },
    };
    assert.equal(run.transact({ ...step, ...bad[name] }).status, 'ignored');
  });
test('Modbus RTU 校验、寄存器与错误帧', () => {
  assert.deepEqual(rtu([1, 3, 0, 0, 0, 10]), [1, 3, 0, 0, 0, 10, 197, 205]);
  const def = sample('modbus-rtu'),
    step = sample('modbus-rtu.steps').steps[0];
  step.request[6] ^= 1;
  assert.equal(bench(def).transact(step).status, 'ignored');
  def.rules[0].request[4] = 2;
  assert.throws(() => validate(def), /Modbus/);
});
test('自定义端口、协议状态与复位，未知命令不返回假读数', () => {
  const def = sample('i2c');
  def.bus = { kind: 'custom', ports: ['SDA', 'SCL'], profile: 'two-pin' };
  def.rules = [
    { request: [1], reply: [], next: 'ready' },
    { request: [], reply: [42], state: 'ready' },
  ];
  const m = bench(def),
    call = (request) => m.transact({ profile: 'two-pin', request });
  assert.equal(call([]).status, 'unsupported');
  call([1]);
  assert.deepEqual(call([]).reply, [42]);
  m.reset();
  assert.equal(call([]).status, 'unsupported');
  def.bus.ports = ['SDA', 'SDA'];
  assert.throws(() => validate(def));
});
test('错误定义拒载', () => {
  for (const change of [
    (d) => (d.code = 'eval'),
    (d) => d.rules.push(d.rules[0]),
    (d) => d.pins.pop(),
    (d) => (d.pins[0].number = '2'),
    (d) => (d.version = 2),
    (d) => (d.bus.address = 128),
    (d) => (d.rules[0].request = [256]),
    (d) => (d.rules[0].reply[0].input = 'bad'),
    (d) => (d.rules[0].reply[0].scale = 10000),
    (d) => (d.rules[0].state = 'never'),
  ]) {
    const d = sample('i2c');
    change(d);
    assert.throws(() => validate(d));
  }
});
test('原图和仿真页实例一一对应，拒绝错位、掉脚、错网和过期引用', () => {
  const def = sample('i2c'),
    { source, placed, sheet, steps } = sample('diagram');
  const page = diagram(sheet);
  assert.throws(() => page.attach(def, source, undefined));
  for (const change of [
    (p) => p.pins.pop(),
    (p) => p.pins[1].x++,
    (p) => (p.pins[0].net = 'GND'),
    (p) => (p.symbol = 'unknown'),
    (p) => (p.rotation = 90),
    (p) => (p.mirror = true),
    (p) => (p.sheet = 'P1'),
    (p) => (p.sourceUid = 'other'),
  ]) {
    const wrong = structuredClone(placed);
    change(wrong);
    assert.throws(() => page.attach(def, source, wrong));
  }
  const first = page.attach(def, source, placed);
  assert.throws(() => page.attach(def, source, { ...placed, primitiveId: 'other' }));
  const second = page.attach(
    def,
    { ...source, uid: 'U13', ref: 'U13' },
    { ...placed, ref: 'U13', sourceUid: 'U13', primitiveId: 'second' },
  );
  page.select(placed.primitiveId).set('temperature', 30.5);
  assert.deepEqual(first.transact(steps[0]).reply, [11, 234]);
  assert.deepEqual(second.transact(steps[0]).reply, [8, 202]);
  page.clear();
  assert.throws(() => first.transact(steps[0]));
  assert.equal(page.select('second'), undefined);
  assert.throws(() => plan(def, { ...source, mpn: 'other' }));
});

test('外部驱动只接受显式注册，实例释放时调用清理钩子', () => {
  const d = sample('i2c'),
    { source, placed, sheet } = sample('diagram');
  d.driver = 'test.trusted';
  assert.throws(() => validate(d));
  delete d.rules;
  assert.equal(validate(d).level, 'requires-driver');
  assert.throws(() => bench(d));
  assert.throws(() => diagram(sheet).attach(d, source, placed), /未注册/);
  let released = 0;
  const reg = standardRegistry().registerDriver(d.driver, () => ({
    ...bench(sample('i2c')),
    dispose() {
      released++;
    },
  }));
  const page = diagram(sheet, reg);
  page.attach(d, source, placed);
  page.clear();
  page.clear();
  assert.equal(released, 1);
});

if (process.env.COSIM_SYMBOL)
  test('SHT31 库符号实测脚位与离线仿真图放置计划', () => {
    const shape = JSON.parse(readFileSync(process.env.COSIM_SYMBOL)).value;
    const d = sample('sht31.binding');
    const nets = ['N_DATA', 'GND', '', 'N_CLOCK', '3V3', '', '', 'GND', ''];
    const source = {
      ...d.match,
      mpn: shape.name,
      sheet: 'P1',
      uid: 'sensor-A',
      ref: 'U27',
      device: shape.device,
      symbol: shape.symbol,
      library: shape.libraryUuid,
      x: 350,
      y: 90,
      rotation: 0,
      mirror: false,
      pins: shape.pins.map(([number, label, x, y]) => ({
        number,
        label,
        x: x + 350,
        y: y + 90,
        net: nets[Number(number) - 1],
      })),
    };
    const target = plan(d, source);
    assert.equal(target.pins.length, 9);
    assert.equal(target.pins.find((p) => p.role === 'SDA').net, 'N_DATA');
    assert.equal(target.pins.find((p) => p.role === 'SCL').net, 'N_CLOCK');
    assert.equal(target.symbol, shape.symbol);
    assert.throws(() => plan(d, { ...source, pins: source.pins.slice(0, 4) }));
    const moved = structuredClone(source);
    moved.pins[0].label = 'SCL';
    assert.throws(() => plan(d, moved));
  });

test('自建器件自动匹配，料号冲突、重名、多模型及缺失可区分', () => {
  const def = sample('i2c');
  const { source } = sample('diagram');
  assert.equal(identify([sample('spi')], source).status, 'unknown');
  const first = identify([def], source);
  assert.equal(first.status, 'identified');
  assert.equal(first.candidates[0].by, 'manufacturer-mpn');
  assert.equal(identify([def, { ...def, id: 'second' }], source).status, 'review');
  assert.throws(() => identify([def, def], source));
  def.match.lcsc = 'C10000';
  assert.equal(identify([def], { ...source, lcsc: 'C10001' }).status, 'review');
  assert.equal(identify([def], { ...source, lcsc: 'C10000', mpn: 'wrong' }).status, 'review');
  assert.equal(identify([def], { ...source, lcsc: 'C10000' }).candidates[0].by, 'lcsc');
});

import { platform } from './platform.mjs';
function mount(kit, def, source) {
  kit.register(def);
  const page = kit.page('Sim1');
  const layout = kit.plan(source);
  page.attach(source, { ...layout, sheet: 'Sim1', primitiveId: 'unit' });
  return page.select('unit');
}
test('注册新协议、图上交互、器件类型和型号，工作区隔离', () => {
  const kit = platform();
  const def = sample('i2c');
  def.category = 'meter';
  def.bus = { kind: 'lab-bus', channel: 3 };
  kit.registry
    .registerProtocol('lab-bus', {
      fields: { channel: { type: 'integer', minimum: 1, maximum: 4 } },
      ports: ['SDA', 'SCL'],
      decode: (b, e) => (e.channel === b.channel ? e.request : null),
      encode: (_b, data) => [42, ...data],
    })
    .registerView('dial', {
      plan: () => ({ mode: 'original' }),
      action: (model, event) => model.transact(event),
    })
    .registerCategory('meter', { ports: ['VDD', 'GND'], view: 'dial' });
  assert.throws(() => platform().register(def));
  assert.throws(() => kit.register({ ...def, bus: { ...def.bus, channel: 5 } }));
  const obj = mount(kit, def, sample('diagram').source);
  assert.throws(() => kit.register(def), /重复注册/);
  def.bus.channel = 1;
  assert.deepEqual(obj.action({ channel: 3, request: [0] }).reply, [42, 8, 202]);
  assert.equal(obj.action({ channel: 1, request: [0] }).status, 'ignored');
});
function pair(category, driver, roles, view = 'original', inputs = []) {
  const def = sample('button');
  Object.assign(def, { category, driver, view, inputs, id: 'lab.' + category });
  def.pins.forEach((p, i) => (p.role = roles[i]));
  const source = {
    ...sample('diagram').source,
    ...def.match,
    pins: def.pins.map(({ number, label }, i) => ({ number, label, x: 10 + i, y: 10, net: 'N' + i })),
  };
  return mount(platform(), def, source);
}
test('按键和开关独立注册，选中不触发，重复动作幂等', () => {
  const btn = pair('button', 'contact.button', ['A', 'B'], 'contact');
  assert.equal(btn.action({ action: 'selected' }).status, 'ignored');
  assert.equal(btn.action({ action: 'Down' }).closed, true);
  assert.equal(btn.action({ action: 'Down' }).changed, false);
  assert.equal(btn.action({ action: 'Up' }).closed, false);
  const sw = pair('switch', 'contact.switch', ['A', 'B'], 'contact');
  assert.equal(sw.action({ action: 'Checked', value: true }).closed, true);
  assert.equal(sw.action({ action: 'Checked', value: true }).changed, false);
});
test('电阻、电容、电感参数交给求解器，LED 接收电流', () => {
  for (const [type, name] of [
    ['resistor', 'ohms'],
    ['capacitor', 'farads'],
    ['inductor', 'henries'],
  ]) {
    const part = pair(type, 'circuit.' + type, ['P', 'N'], 'original', [
      { name, unit: 'SI', min: 0, max: 1, initial: 0 },
    ]);
    part.set(name, 0.001);
    assert.deepEqual(part.transact({ action: 'stamp' }), {
      status: 'matched',
      type,
      nets: ['N0', 'N1'],
      [name]: 0.001,
    });
  }
  const led = pair('led', 'display.led', ['A', 'K'], 'lamp');
  assert.equal(led.action({ currentMA: 0 }).brightness, 0);
  assert.equal(led.action({ currentMA: 5 }).brightness, 255);
});
