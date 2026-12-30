import assert from 'node:assert/strict';
import test from 'node:test';
import { bh1750 } from '../../core/devices/bh1750.ts';
import { bmp280 } from '../../core/devices/bmp280.ts';
import { dht11 } from '../../core/devices/dht11.ts';
import { bindI2cSensor } from '../../core/devices/i2c-sensors.ts';
import { l3gd20 } from '../../core/devices/l3gd20.ts';
import { mountPinModule } from '../../core/devices/pin-module.ts';
import { bindSht31, Sht31 } from '../../core/devices/sht31.ts';
import { Peripherals } from '../../core/runtime/peripherals.ts';
import { Network } from '../../core/solver/network.ts';
import sht31 from '../../sensor-sdk/examples/sht31.binding.json' with { type: 'json' };

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + ' ≠ ' + b);

// Supply impedance is injected below the normal wiring preflight to
// distinguish an actual electrical load from a constant UI reading.
function bench(t, sensor, pins = {}, resistors = []) {
  const bus = new Peripherals();
  t.after(() => bus.stop());
  const def = sensor.definition ?? sensor;
  const nets = [''];
  for (const pin of def.pins) nets[pin.number] = pins[pin.role] ?? (pin.role === 'VDD' ? '3V3' : pin.role);
  const part = { uid: 'a', ref: 'S1', profile: def.id, nets };
  const board = { parts: [part, ...resistors], sensors: [part], leds: [], switches: [], resistors };
  const net = new Network(board, { vdd: 3.3, resistance: new Map() }, 1);
  const wiring = { addr: def.bus.address, pins: { SDA: 0, SCL: 1 } };
  if (sensor === sht31) bindSht31(bus, part, new Sht31(def, wiring, 1), () => def);
  else if (def.bus.kind === 'i2c') bindI2cSensor(bus, part, wiring, 1, sensor, () => def);
  else mountPinModule(bus, part, sensor, 1, () => def);
  let now = 0, drivers = {};
  function settle() {
    for (let n = 0; n < 6; n++) {
      const pads = Object.entries(drivers).map(([a, high]) => ({
        a, b: high ? '3V3' : 'GND', r: high ? 4700 : 30, drop: 0,
      }));
      bus.stamp(pads);
      net.drive(pads, new Set(), now);
      if (!bus.observe(now, net)) return;
    }
    assert.fail('传感器支路未收敛');
  }
  function drive(values) {
    now++;
    drivers = values;
    settle();
  }
  function i2c(...data) {
    const pins = (SDA, SCL) => drive({ SDA, SCL });
    pins(true, true);
    pins(false, true);
    for (const value of [def.bus.address << 1, ...data]) {
      for (let bit = 7; bit >= 0; bit--) {
        const high = !!(value & (1 << bit));
        pins(high, false);
        pins(high, true);
      }
      pins(true, false);
      pins(true, true);
      assert.equal(net.digital('SDA'), false, '无应答');
    }
    pins(false, false);
    pins(false, true);
    pins(true, true);
  }
  function ctrl1(value) {
    const pins = (CS, SCK, MOSI) => drive({ CS, SCK, MOSI });
    pins(1, 0, 0);
    pins(0, 0, 0);
    for (const byte of [0x20, value]) {
      for (let bit = 7; bit >= 0; bit--) {
        pins(0, 1, (byte >> bit) & 1);
        pins(0, 0, (byte >> bit) & 1);
      }
    }
    pins(1, 0, 0);
  }
  settle();
  const rows = () => bus.measurements(net, new Set(['a']));
  assert.deepEqual(bus.measurements(net, new Set(['b'])), []);
  assert.equal(rows()[0].path, 'VDD → GND（估算）');
  assert.ok(rows().slice(1).every(row => row.path.endsWith('→ VSS')));
  return {
    rows, net, i2c, ctrl1,
    ua(value) { close(rows()[0].ma * 1000, value); },
    finish() { assert.ok(Number.isFinite(bus.next) && bus.next > now); now = bus.next; settle(); },
  };
}

test('DHT11 供电电流经过 VDD 和第三脚 GND，局部压降与串联支路守恒', (t) => {
  const { net, rows } = bench(t, dht11, { VDD: 'P', GND: 'N' }, [
    { uid: 'feed', nets: ['', '3V3', 'P'], ohms: 100 },
    { uid: 'return', nets: ['', 'N', 'GND'], ohms: 100 },
  ]);
  const [power, signal] = rows();
  close(power.drop, net.voltage('P', 'N'));
  close(power.ma, 3300 / (55000 + 200));
  close(power.ma, net.voltage('3V3', 'P') * 10);
  close(power.ma, net.voltage('N', 'GND') * 10);
  assert.equal(signal.path, 'DATA → VSS');
  assert.equal(signal.ma, null);
  const isolated = bench(t, dht11, { VDD: 'P', GND: 'N' });
  assert.equal(isolated.rows()[0].ma, null);
  assert.equal(isolated.rows()[0].drop, null);
});

test('SHT31 单次转换结束即恢复待机，读取状态不触发测量', (t) => {
  const sensor = bench(t, sht31);
  sensor.ua(0.2);
  sensor.i2c(0xf3, 0x2d);
  sensor.ua(0.2);
  sensor.i2c(0x24, 0x00);
  sensor.ua(600);
  sensor.finish();
  sensor.ua(0.2);
});

test('BH1750 单次自动掉电，连续测量及显式掉电相互独立', (t) => {
  const light = bench(t, bh1750);
  light.ua(0.01);
  light.i2c(0x20);
  light.ua(120);
  light.finish();
  light.ua(0.01);
  light.i2c(0x10);
  light.finish();
  light.ua(120);
  light.i2c(0);
  light.ua(0.01);
});

test('BMP280 睡眠、仅测温、气压转换与普通模式待机', (t) => {
  const pressure = bench(t, bmp280);
  pressure.ua(0.1);
  pressure.i2c(0xf4, 0x21);
  pressure.ua(325);
  pressure.finish();
  pressure.ua(0.1);
  pressure.i2c(0xf4, 0x27);
  pressure.ua(720);
  pressure.finish();
  pressure.ua(0.2);
  pressure.finish();
  pressure.ua(720);
});

test('L3GD20 的 CTRL_REG1 通过 SPI 切换掉电、睡眠与工作电流', (t) => {
  const gyro = bench(t, l3gd20);
  gyro.ua(5);
  gyro.ctrl1(8);
  gyro.ua(2000);
  gyro.ctrl1(15);
  gyro.ua(6100);
  gyro.ctrl1(7);
  gyro.ua(5);
});
