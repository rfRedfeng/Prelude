import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { connect, json, root, temporary } from '../../parity/client.mjs';
import { espModels } from '../../../kernel/ESP/esp.ts';
import { familyPackages } from '../../../kernel/families/index.ts';
import { espPackage } from '../../../kernel/ESP/package.ts';

const targets = [espPackage('C3'), espPackage('S3'), ...familyPackages(new Set(espModels.map(m => m.id)))];
const part = (uid, profile, terminals) => ({ uid, ref: uid, profile, version: 1, terminals });
const supply = { VDD: '3V3', GND: 'GND' };
const lines = ['SCL', 'SDA', 'SCK', 'MOSI', 'MISO', 'CS'];

for (const { device, backend } of targets) {
  const key = backend.assets[0].split('.')[0];
  test(key + ' · ESP-IDF 软件 I²C 地址应答和 SPI JEDEC ID', async t => {
    const dir = temporary(t);
    const kit = 'lab/debug-engines/';
    const assets = json(kit + key + '-gpio.assets.json');
    for (const resource of assets.resources) {
      const firmware = resource.id === assets.firmware[0].asset;
      const source = join(root, firmware ? 'lab/upstream/esp/buses/' + key + '.bin' : kit + resource.id);
      if (firmware) resource.sha256 = createHash('sha256').update(readFileSync(source)).digest('hex');
      copyFileSync(source, join(dir, resource.id));
    }
    const circuit = json(kit + key + '-gpio.json');
    const mcu = circuit.parts.find(p => p.uid === 'U1');
    for (const { role } of device.pins)
      if (/^IO\d+$/.test(role)) mcu.terminals[role] = lines[Number(role.slice(2))] ?? null;
    circuit.parts = [
      mcu,
      ...lines.slice(0, 2).map((N, i) => ({ ...part('R' + (i + 1), 'generic.resistor', { P: '3V3', N }), ohms: 4700 })),
      part('LX1', 'rohm.bh1750.i2c.v1', { ...supply, SCL: 'SCL', SDA: 'SDA', ADDR: 'GND' }),
      part('U2', 'winbond.w25q32jv.spi.v1', { ...supply, SCK: 'SCK', MOSI: 'MOSI', MISO: 'MISO', CS: 'CS', WP: '3V3', HOLD: '3V3' }),
    ];
    const { call } = await connect(t, dir);
    const { sessionId } = await call('cosim_debug_start', { circuit, assets });
    await call('cosim_debug_advance', { sessionId, timeUs: 115000 });
    const { uart } = await call('cosim_debug_inspect', { sessionId, uid: 'U1' });
    assert.match(uart, /BUS light=1 absent=0 flash=ef4016 raw=360\b/, uart.slice(-300));
    await call('cosim_debug_stop', { sessionId });
  });
}
