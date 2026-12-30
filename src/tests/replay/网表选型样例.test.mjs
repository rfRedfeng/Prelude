// 单页离线验证。只用真实快照中的 MCU 行，传感器和连接条件为合成输入。
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { identify, profiles } from './网表选型样例.mjs';
import { plan } from '../../sensor-sdk/diagram.mjs';
import { traceGraph } from './条件接线样例.mjs';

const [chip, sensor] = profiles;
function instance(p, ref, nets) {
  return {
    props: {
      Designator: ref,
      Supplier: p.supplier,
      'Supplier Part': p.supplierPart,
      'Manufacturer Part': p.mpn,
      Manufacturer: p.manufacturer,
      FootprintName: p.footprintName,
    },
    pinInfoMap: Object.fromEntries(
      Object.entries(p.symbolPins).map(([number, name]) => [
        number,
        { number, name, net: nets[number] ?? '' },
      ]),
    ),
  };
}

test('自建符号在没有料号时按厂商和完整型号找候选，核验封装和脚号', () => {
  const part = instance(sensor, 'TEMP_A', {});
  assert.equal(identify(part), sensor.profileId);
  part.props.Designator = 'U99';
  delete part.props['Supplier Part'];
  assert.equal(identify(part), sensor.profileId);
  assert.equal(identify(part, { dnp: true }), 'excluded');
  const module = structuredClone(part);
  module.pinInfoMap = Object.fromEntries(Object.entries(module.pinInfoMap).slice(0, 4));
  assert.equal(identify(module), 'review');
  part.pinInfoMap[1].name = 'SCL';
  assert.equal(identify(part), 'review');
  part.props['Manufacturer Part'] = '温湿度模块';
  assert.equal(identify(part), 'unknown');
});

test('SDA 经已装零欧与跳线，从实际网表追踪 GPIO，隔离开路和多候选', async () => {
  const file = process.env.COSIM_PAGE;
  const snapshot = file && JSON.parse(readFileSync(file)).value;
  const mcu = file
    ? Object.values(snapshot.components).find((c) => identify(c) === chip.profileId)
    : instance(chip, 'CTRL', { 1: '3V3', 4: 'nA', 5: 'nB', 6: 'nC', 9: 'GND' });
  assert.ok(mcu, '未找到档案匹配的主控');
  assert.equal(identify(mcu), chip.profileId);
  const net = (n) => Object.values(mcu.pinInfoMap).find((p) => String(p.number) === String(n)).net;
  const part = instance(sensor, 'TEMP_A', { 1: 'sense', 4: net(5), 2: net(9), 5: net(1), 8: net(9) });
  const profile = profiles.find((p) => p.profileId === identify(part));
  let binding;
  if (process.env.COSIM_SYMBOL) {
    const shape = JSON.parse(readFileSync(process.env.COSIM_SYMBOL)).value;
    const def = JSON.parse(
      readFileSync(new URL('../../sensor-sdk/examples/sht31.binding.json', import.meta.url)),
    );
    const source = {
      ...def.match,
      mpn: shape.name,
      sheet: 'P1',
      uid: 'sensor-A',
      ref: part.props.Designator,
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
        net: part.pinInfoMap[number].net,
      })),
    };
    // 用内存快照模拟放置后回读。没有调用编辑器写入。
    const placed = { ...plan(def, source), sheet: 'Sim1', primitiveId: 'virtual-target-1' };
    binding = { def, source, placed };
  }
  // 只读快照缺少库标识和朝向，这两项在测试中用固定值模拟。
  let controller;
  if (snapshot) {
    const def = JSON.parse(
      readFileSync(new URL('../../sensor-sdk/examples/esp32c3.binding.json', import.meta.url)),
    );
    const {
      uid,
      pos: [ref, x, y, pads],
    } = snapshot.parts.find((p) => snapshot.components[p.uid] === mcu);
    const source = {
      sheet: 'P1',
      uid,
      ref,
      x,
      y,
      library: 'snapshot',
      rotation: 0,
      mirror: false,
      device: mcu.props.Device,
      symbol: mcu.props.Symbol,
      manufacturer: chip.manufacturer,
      mpn: mcu.props['Manufacturer Part'],
      lcsc: mcu.props['Supplier Part'],
      footprint: mcu.props.FootprintName,
      pins: pads.map(([number, label, x, y]) => ({ number, label, x, y, net: net(number) })),
    };
    controller = {
      def,
      source,
      placed: { ...plan(def, source), sheet: 'Sim1', primitiveId: 'virtual-controller' },
    };
  }
  const edges = [
    { ref: 'R37', kind: 'resistor', value: '0R', pins: { 1: 'sense', 2: 'mid' }, fit: true },
    { ref: 'JP2', kind: 'jumper3', state: '12', pins: { 1: net(4), 2: 'mid', 3: net(6) }, fit: true },
  ];
  function trace(port) {
    const graph = traceGraph(edges);
    const from = binding
      ? binding.placed.pins.find((p) => p.role === port).net
      : part.pinInfoMap[profile.portToPin[port]].net;
    return Object.values(mcu.pinInfoMap).flatMap((pin) => {
      const via = graph.path(from, pin.net);
      return via === null ? [] : [{ gpio: chip.supportedGpioByPin[pin.number] ?? null, via }];
    });
  }
  function resolve() {
    const pins = {};
    for (const port of Object.keys(profile.portToPin)) {
      const routes = trace(port);
      if (routes.length !== 1 || routes[0].gpio === null) throw Error('连通路径不唯一或不支持');
      pins[port] = routes[0].gpio;
    }
    const pin = (number) => part.pinInfoMap[number].net;
    const a = profile.address;
    if (
      !pin(a.lowReference) ||
      !pin(a.highReference) ||
      pin(a.lowReference) === pin(a.highReference) ||
      pin(a.pin) !== pin(a.lowReference) ||
      pins.SDA === pins.SCL
    )
      throw Error('本试验仅验证低地址且信号分离的接线');
    if (binding) assert.equal(binding.def.bus.address, a.low);
    return { pins, addr: a.low, modelRef: profile.modelRef, binding, controller };
  }
  assert.deepEqual(trace('SCL'), [{ gpio: 6, via: [] }]);
  assert.deepEqual(trace('SDA'), [{ gpio: 5, via: ['R37[1-2]', 'JP2[1-2]'] }]);
  const original = resolve();
  part.pinInfoMap[2].net = '';
  assert.throws(resolve, /低地址/);
  part.pinInfoMap[2].net = net(9);
  part.pinInfoMap[5].net = net(9);
  assert.throws(resolve, /低地址/);
  part.pinInfoMap[5].net = net(1);
  edges[1].state = '23';
  assert.deepEqual(trace('SDA'), [{ gpio: 7, via: ['R37[1-2]', 'JP2[2-3]'] }]);
  const changed = resolve();
  edges.push({ ref: 'SW4', kind: 'spst', state: 'closed', pins: { 1: 'mid', 2: net(4) }, fit: true });
  assert.equal(trace('SDA').length, 2);
  assert.throws(resolve, /路径/);
  edges[2].state = 'open';
  edges[1].state = 'open';
  assert.deepEqual(trace('SDA'), []);
  edges[1].state = '12';
  edges[0].fit = false;
  assert.deepEqual(trace('SDA'), []);
  assert.throws(resolve, /路径/);
  edges[0].fit = true;
  assert.deepEqual(resolve(), original);
  if (process.env.COSIM_SENSOR === '1') {
    const { runSensor } = await import('./传感器固件回放.mjs');
    await runSensor(original, false);
    await runSensor(changed, true);
    await runSensor(resolve(), false);
  }
});
