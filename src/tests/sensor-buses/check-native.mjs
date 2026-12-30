// Verify captured native graph results separately from rendering and host ERC.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const folder = process.argv[2];
assert.ok(folder, '请指定原生记录目录');
const read = async name => JSON.parse(await readFile(join(folder, name + '.json'), 'utf8'));
const last = rows => rows.at(-1);
const broken = 0xffffffff;
function checkGood({ values, storage, sensors, pixels }) {
  assert.deepEqual(values.slice(0,10), [300,925,0x58,98050,295,8,0xd4,10000,(-5000)>>>0,2000]);
  assert.deepEqual(values.slice(10,18), [0xef4016,255,3,0xa5,0x5a,0xa5,3,255]);
  assert.deepEqual(values.slice(18,27), [55,25,broken,broken,55,35,0,450,925]);
  assert.equal(sensors.TH1,2);
  assert.deepEqual([storage[0].programs,storage[0].erases,storage[0].busy], [2,1,false]);
  assert.deepEqual(pixels.slice(0,3),[255,255,192]);
}
checkGood(last(await read('f429-intact')));
checkGood(last(await read('f429-recovered')));
const i2c = last(await read('f429-i2c'));
assert.equal(i2c.values[0],broken);
assert.deepEqual(i2c.values.slice(1,4),[925,0x58,98050]);
assert.equal(i2c.sensors.LX1,0);
const pressure = last(await read('f429-bmp'));
assert.deepEqual(pressure.values.slice(0,4),[300,925,broken,broken]);
assert.equal(pressure.sensors.BP1,0);
const dht = last(await read('f429-dht'));
assert.equal(dht.values[18],broken);
assert.equal(dht.sensors.TH1,0);
assert.equal(dht.values[10],0xef4016);
const gyro = last(await read('f429-gyro'));
assert.notEqual(gyro.values[6],0xd4);
assert.equal(gyro.sensors.GY1,0);
assert.equal(gyro.values[17],255);
assert.equal(gyro.storage[0].erases,1);
const flash = last(await read('f429-flash'));
assert.notEqual(flash.values[10],0xef4016);
assert.deepEqual(flash.values.slice(6,10),[0xd4,10000,(-5000)>>>0,2000]);
assert.deepEqual([flash.storage[0].reads,flash.storage[0].programs,flash.storage[0].erases],[0,0,0]);
const classroom = last(await read('f103-teaching'));
const lamps = Object.fromEntries(classroom.leds.map(({ ref, ma })=>[ref, ma]));
assert.deepEqual(Object.keys(lamps).sort(),['D1','D2','D3','D4']);
for (const ma of Object.values(lamps)) assert.ok(ma>3 && ma<3.6);
console.log('F429 正常、五处断线及恢复，F103 四灯通过');
