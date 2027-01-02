import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { connect, json, root, temporary } from '../../parity/client.mjs';
import { espModels } from '../../../kernel/ESP/esp.ts';
import { familyPackages } from '../../../kernel/families/index.ts';
import { espPackage } from '../../../kernel/ESP/package.ts';

const pins = { ...json('kernel/debug-assets.json'), ...json('kernel/families/assets.json') };
const targets = [espPackage('C3'), espPackage('S3'), ...familyPackages(new Set(espModels.map(m => m.id)))];
const part = (uid, profile, terminals) => ({ uid, ref: uid, profile, version: 1, terminals });
const supply = { VDD: '3V3', GND: 'GND' };
const lines = ['SCL', 'SDA', 'SCK', 'MOSI', 'MISO', 'CS', 'LOOP', 'LOOP'];

for (const { device, target, backend } of targets) {
  const key = backend.assets[0].split('.')[0];
  for (const extended of [false, true])
  for (const disconnected of [false, true]) test(key + (extended ? ' · SPI 模式 3 分段 / UART1 DMA / I²C 改接 · ' : ' · SPI2 模式 0 DMA / UART1 / I²C0 · ') + (disconnected ? '断开 MISO 和 RX' : '正常接线'), async t => {
    const dir = temporary(t);
    const asset = key + (extended ? '-extended.bin' : '-hardware.bin');
    const resources = [...backend.assets, asset].map(id => {
      const source = join(root, id === asset ? 'lab/upstream/esp/' + (extended ? 'extended/' : 'hardware/') + key + '.bin' : 'lab/debug-engines/' + id);
      const sha256 = createHash('sha256').update(readFileSync(source)).digest('hex');
      if (pins[id]) assert.equal(sha256, pins[id], id);
      copyFileSync(source, join(dir, id));
      return { id, sha256 };
    });
    const assets = { version: 1, resources, firmware: [{ uid: 'U1', target: target.id, engine: target.engine, asset }] };
    const circuit = { version: 1, supply: { power: '3V3', ground: 'GND', volts: 3.3 }, omitted: [] };
    const power = { ...supply, EN: '3V3', EP: 'GND' };
    const mcu = part('U1', device.id, Object.fromEntries(device.pins.map(({role}) => [role, power[role] ?? null])));
    const nets = key === 'classic' ? [...lines.slice(0, 6), ...Array(12).fill(null), 'LOOP', 'LOOP'] : [...lines];
    if (extended) {
      for (const i of [0, 2, 4]) [nets[i], nets[i+1]] = [nets[i+1], nets[i]];
    }
    if (disconnected) {
      nets[extended ? 5 : 4] = 'GND';
      nets[nets.length - (extended ? 2 : 1)] = '3V3';
    }
    for (const { role } of device.pins)
      if (/^IO\d+$/.test(role)) mcu.terminals[role] = nets[Number(role.slice(2))] ?? null;
    circuit.parts = [
      mcu,
      ...lines.slice(0, 2).map((N, i) => ({ ...part('R' + (i + 1), 'generic.resistor', { P: '3V3', N }), ohms: 4700 })),
      part('LX1', 'rohm.bh1750.i2c.v1', { ...supply, SCL: 'SCL', SDA: 'SDA', ADDR: 'GND' }),
      part('U2', 'winbond.w25q32jv.spi.v1', { ...supply, SCK: 'SCK', MOSI: 'MOSI', MISO: 'MISO', CS: 'CS', WP: '3V3', HOLD: '3V3' }),
    ];
    if (extended) {
      for (const item of circuit.parts)
        for (const [role, net] of Object.entries(item.terminals))
          if (net === '3V3') item.terminals[role] = 'VREG';
      circuit.parts.push(part('VR1', 'generic.ldo33', { IN: '5V', GND: 'GND', OUT: 'VREG' }));
    }
    const { call } = await connect(t, dir);
    const { sessionId } = await call('cosim_debug_start', { circuit, assets });
    if (disconnected)
      await call('cosim_debug_input', { sessionId, input: { uid: 'LX1', name: 'illuminance', value: 500 } });
    await call('cosim_debug_advance', { sessionId, timeUs: 160000 });
    const { uart } = await call('cosim_debug_inspect', { sessionId, uid: 'U1' });

    if (extended) {
      assert.match(uart, disconnected ? /SPI CMD=000000/ : /SPI CMD=ef4016/, uart.slice(-520));
      assert.match(uart, disconnected ? /SPI ADDR=00000000/ : /SPI ADDR=6300a57e/);
      assert.match(uart, /I2C ALT=0/);
      assert.match(uart, disconnected ? /UART DMA sent=4 recv=0 data=00000000/ : /UART DMA sent=4 recv=4 data=6300a57e/);
    } else {
      assert.match(uart, disconnected ? /SPI2 DMA flash=000000/ : /SPI2 DMA flash=ef4016\b/, uart.slice(-300));
      assert.match(uart, disconnected ? /UART1 got=0 byte=00/ : /UART1 got=1 byte=5a/);
      assert.match(uart, disconnected ? /BH1750 raw=600/ : /BH1750 raw=360/);
    }
    await call('cosim_debug_stop', { sessionId });
  });
}
