// Replay packaged C3 and F429 firmware on the shared CircuitIR fixtures. EDA project
// import and native window rendering remain separate acceptance tests.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createHost } from '../src/cli/assembly.mjs';
import { createAssetReader } from '../src/core/api/index.ts';
import { decode } from '../src/core/measurement/decode.mjs';
import { Recorder } from '../src/core/measurement/recorder.ts';
import { targets } from '../src/extension/src/firmware.ts';
import { bundledActions, exampleImage } from '../src/extension/src/firmware-examples.ts';
import { FirmwareBank, completeImages } from '../src/extension/src/firmware-bank.ts';

const read = path => readFile(new URL('../src/' + path, import.meta.url));
const hashes = new Map((await read('REBUILD-INPUTS.sha256')).toString().trim().split(/\r?\n/).map(row => {
  const [hash, path] = row.split(/\s+/);
  return [path, hash];
}));
const paths = new Map([['c3.wasm', 'lab/debug-engines/c3.wasm'], ['c3.rom', 'lab/c3-core/c3.rom']]);
for (const [example, action] of Object.entries(bundledActions)) {
  const { asset } = exampleImage(action, example === 'buses' ? 'stm32f429ig' : 'esp32c3', true);
  paths.set(asset, asset.startsWith('mqtt-') ? 'lab/mqtt-thermal/' + asset.slice(5) : 'lab/prelude-examples/' + asset);
}
paths.set('stm32f429.wasm', 'lab/stm32-f4/stm32f429.wasm');
let archive;
if (process.argv[2]) {
  const JSZip = createRequire(new URL('../src/extension/package.json', import.meta.url))('jszip');
  archive = await JSZip.loadAsync(await readFile(process.argv[2]));
}
const asset = createAssetReader([...paths].map(([id, file]) => ({ id, sha256: hashes.get(file) })),
  id => archive ? archive.file('dist/' + id).async('uint8array') : read(paths.get(id)));

// The three UART variants are selectable from the same firmware menu.
for (const name of paths.keys()) if (name.startsWith('mqtt-')) await asset(name);

async function run(example, fixture, check, disconnected = false) {
  const circuit = JSON.parse(await read(fixture));
  const part = { ...circuit.parts.find(p => p.uid === 'U1'), props: {} };
  if (disconnected) [part.terminals.IO7, part.terminals.IO8] = [part.terminals.IO8, part.terminals.IO7];
  const options = exampleImage(bundledActions[example], 'esp32c3', true);
  const image = targets.bind(part, options.title, await asset(options.asset));
  const board = { controllers: [{ part }], mcu: part };
  const records = new Map();
  const store = { read: key => records.get(key), write: (key, value) => records.set(key, value) };
  const scope = { project: example, frame: 'frame', source: 'source' };
  const bank = new FirmwareBank(store);
  await bank.restore(board, scope);
  await bank.program(part, { ...image, example: options.example });
  const reopened = new FirmwareBank(store);
  await reopened.restore(board, { ...scope, project: 'other' });
  assert.equal(reopened.images.size, 0);
  await reopened.restore(board, scope);
  const restored = completeImages(board, reopened.images);
  assert.equal(restored.example, example);
  assert.equal(restored.flash, 'restored');
  assert.deepEqual(restored.bytes, image.bytes);
  const firmware = [{ uid: 'U1', target: 'esp32c3', engine: 'esp32sim', asset: options.asset }];
  const recorder = new Recorder();
  const host = createHost({ assets: { firmware } });
  const session = await host.app.createSession({ circuit, firmware,
    asset: id => id === options.asset ? Promise.resolve(restored.bytes) : asset(id) }, { recorder });
  try {
    await check(session, recorder, disconnected);
  } finally {
    session.stop();
  }
  assert.ok(session.stopped);
  console.log('PASS', example, options.asset, disconnected ? 'IO7 → IO8' : 'normal');
}

function thermal(session, _, wrong) {
  let reads = 0, offset = 0;
  for (const [index, t] of [28, 29, 30, 29, 28].entries()) {
    session.setInput({ uid: 'U2', name: 'temperature', value: t });
    session.advanceTo((index + 1) * 200000);
    const { devices, controllers, currentsMA } = session.observe();
    const on = index === 2 || index === 3;
    assert.ok(devices.U2.reads > reads);
    reads = devices.U2.reads;
    const serial = controllers.U1.uart;
    assert.ok(serial.slice(offset).includes('T=' + t.toFixed(2) + ' C GPIO7=' + Number(on)));
    offset = serial.length;
    assert.ok(on && !wrong ? currentsMA.D1 > 3.5 && currentsMA.D1 < 3.53 : Math.abs(currentsMA.D1) < 1e-5);
  }
}

function pwm(session, recorder) {
  recorder.begin(['GND', 'LIGHT', 'SDA', 'SCL'].map((net, i) => ({ net, label: net, channel: i ? 'D' + (i - 1) : 'GND' })));
  recorder.request(600);
  session.advanceTo(600000);
  recorder.advance(600e9);
  const segment = recorder.status().segment;
  assert.ok(segment.done && !segment.full);
  const rows = [];
  for (let i = 0; rows.length < segment.count; i++) {
    const chunk = recorder.chunk(segment.id, i).rows;
    assert.ok(chunk.length);
    rows.push(...chunk);
  }
  const edges = rows.filter((r, i) => i && rows[i - 1][1] < 1.65 && r[1] > 1.65);
  const cycles = edges.slice(1).map((r, i) => (r[0] - edges[i][0]) / 1e6);
  assert.ok(cycles.length > 25 && cycles.every(t => Math.abs(t - 10000) < 1));
  const frames = decode(rows, segment.end, { protocol: 'i2c', x: 2, y: 3, threshold: 1.65 });
  assert.ok(frames.some(f => f.label === '0x44 读 ACK'));
  assert.ok(session.observe().devices.TH1.reads >= 7);
  for (const [uid, us, high] of [['SW1', 650000, true], ['SW2', 700000, false]]) {
    session.setInput({ uid, name: 'closed', value: true });
    session.advanceTo(us);
    assert.equal(session.observe().controllers.U1.ports[7].level, high);
  }
}

// The C header stores SSD1306 pages (vertical LSB first). The public
// observation API packs each row horizontally, most significant bit first.
const header = await readFile(new URL('./03-LCD-OLED/firmware/kitten.h', import.meta.url), 'utf8');
function frame(name) {
  const data = header.split('uint8_t ' + name + '[')[1].split('};')[0];
  const bytes = Array.from(data.matchAll(/0x([a-f0-9]{2})/ig), m => Number.parseInt(m[1], 16));
  assert.equal(bytes.length, 1024);
  const output = Buffer.alloc(1024);
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 128; x++) {
      if (bytes[(y >> 3) * 128 + x] & (1 << (y & 7))) output[y * 16 + (x >> 3)] |= 128 >> (x & 7);
    }
  }
  return output;
}

function displays(session) {
  for (let us = 200000; us <= 2400000; us += 200000) session.advanceTo(us);
  const { displays } = session.observe();
  const lcd = displays.find(d => d.uid === 'LCD1');
  const oled = displays.find(d => d.uid === 'OLED1');
  assert.ok(lcd.on && lcd.backlight && oled.on);
  assert.deepEqual(lcd.lines.map(line => line.trim()), ['Hello world!!', '=^.^=']);
  const open = frame('kitten'), blink = frame('kitten_blink');
  assert.notDeepEqual(open, blink);
  let seenOpen = false, seenBlink = false;
  for (let us = 2410000; us <= 2800000; us += 10000) {
    session.advanceTo(us);
    const pixels = Buffer.from(session.observe().displays.find(d => d.uid === 'OLED1').pixels);
    if (pixels.equals(open)) seenOpen = true;
    if (pixels.equals(blink)) seenBlink = true;
  }
  assert.ok(seenOpen && seenBlink, 'OLED 应依次绘制完整的睁眼和眨眼画面');
}

for (const wrong of [false, true, false]) await run('thermal', 'tests/esp/c3.json', thermal, wrong);
await run('pwm', 'examples/pwm-breath/sht31/layout.json', pwm);
await run('displays', 'examples/display/cat/circuit.json', displays);

const { verifyBuses } = await import('./04-Bus-Display/verify.mjs');
await verifyBuses(asset);
