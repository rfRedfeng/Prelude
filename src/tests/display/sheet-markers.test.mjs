import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { labParts } from '../../extension/src/lab-parts.ts';
import { displayLayout } from '../../extension/src/display-layout.ts';
import { displayMarkers } from '../../extension/src/display-markers.ts';

const capture = new URL('../../lab/display/panels.json', import.meta.url);
const preview = new URL('on-sheet.svg', capture);

// Render the same symbol records as the library, in schematic units (Y up).
// This is a geometry check, not a capture of the native CAD canvas.
function symbol(frame, top) {
  const spec = labParts.find(p => p.model === frame.profile && p.glass);
  assert.ok(spec);
  const rows = spec.source.trim().split('\n').map(row => JSON.parse(row));
  const [left, high, right, low] = rows.find(r => r[0] === 'PART')[2].BBOX;
  const y = top - high;
  const glass = rows.find(r => r[0] === 'RECT' && r[9] === 'glass');
  assert.ok(glass, '扩展库符号缺少显示区域');
  const pins = rows.filter(r => r[0] === 'PIN').map(([, id, , , x, py]) => ({
    number: rows.find(a => a[0] === 'ATTR' && a[2] === id && a[3] === 'NUMBER')[4], x, y: y + py,
  }));
  assert.equal(pins.length, 4);
  const part = { id: frame.uid, uid: frame.uid, ref: frame.ref, model: 'display', profile: frame.profile,
    x: 0, y, rotation: 0, mirror: false, props: spec.attributes(), pins };
  const styles = new Map(rows.filter(r => r[0].endsWith('STYLE')).map(r => [r[1], r]));
  function pen(id) {
    const s = styles.get(id);
    return `stroke="${s[2]}" stroke-width="${s[5]}"`;
  }
  function text(x, py, label, id) {
    const s = styles.get(id);
    const anchor = ['start', 'middle', 'end'][s[10]];
    const value = label.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
    return `<text x="${x}" y="${-py}" text-anchor="${anchor}" dominant-baseline="central" fill="${s[2]}" font-size="${s[4]}" font-weight="${s[5] ? 700 : 400}">${value}</text>`;
  }
  const drawing = [];
  for (const r of rows) {
    if (r[0] === 'RECT')
      drawing.push(`<rect x="${r[2]}" y="${-r[3]}" width="${r[4] - r[2]}" height="${r[3] - r[5]}" rx="${r[6]}" ry="${r[7]}" ${pen(r[9])}/>`);
    if (r[0] === 'POLY')
      drawing.push(`<polyline points="${r[2].map((v, i) => i % 2 ? -v : v).join(' ')}" ${pen(r[4])}/>`);
    if (r[0] === 'TEXT') drawing.push(text(r[2], r[3], r[5], r[6]));
    if (r[0] === 'PIN') {
      assert.ok(r[7] === 0 || r[7] === 180);
      drawing.push(`<path d="M${r[4]} ${-r[5]}h${r[7] ? -r[6] : r[6]}" stroke="${r[8]}"/>`);
    }
    if (r[0] === 'ATTR' && r[6]) drawing.push(text(r[7], r[8], r[4], r[10]));
  }
  return { part, frame, left, right, top, bottom: y + low,
    svg: `<g transform="translate(0 ${-y})">${drawing.join('\n')}</g>` };
}

function checkFrame({ frame, left, right, top, bottom }, layout) {
  const markers = displayMarkers(frame, layout);
  const { width, height } = frame;
  const data = Array(frame.pixels.length).fill(0);
  const shapes = [];
  let borders = 0, anchors = 0;
  for (const m of markers) {
    if (m.type === 'rectangle') {
      borders++;
      const y = Math.max(m.top, m.bottom);
      const h = Math.abs(m.top - m.bottom);
      assert.deepEqual([m.right - m.left, h], [width + 4, height + 4]);
      assert.ok(m.right < left || m.left > right || y < bottom || y - h > top, '像素框不应遮挡紧凑符号');
      assert.ok(m.left <= layout.x - width / 2 && m.right >= layout.x + width / 2);
      assert.ok(y >= layout.y + height / 2 && y - h <= layout.y - height / 2);
      shapes.push(`<rect x="${m.left}" y="${-y}" width="${m.right - m.left}" height="${h}"/>`);
      continue;
    }
    assert.equal(m.type, 'line');
    if (m.startX === layout.anchor.x && m.startY === layout.anchor.y) {
      anchors++;
      shapes.push(`<path d="M${m.startX} ${-m.startY}L${m.endX} ${-m.endY}"/>`);
      continue;
    }
    assert.equal(m.startY, m.endY);
    // Recover each covered pixel center from the host's horizontal runs.
    const row = layout.y + height / 2 - m.startY - 0.5;
    const first = Math.ceil(m.startX - layout.x + width / 2 - 0.5);
    const last = Math.floor(m.endX - layout.x + width / 2 - 0.5);
    assert.ok(Number.isInteger(row) && row >= 0 && row < height);
    assert.ok(first >= 0 && last >= first && last < width);
    for (let x = first; x <= last; x++) data[row * Math.ceil(width / 8) + (x >> 3)] |= 128 >> (x & 7);
    shapes.push(`<path d="M${m.startX} ${-m.startY}H${m.endX}"/>`);
  }
  assert.equal(borders, 1);
  assert.equal(anchors, 1);
  assert.ok(data.some(Boolean));
  assert.deepEqual(data, frame.pixels);
  return `<g stroke="#18b5ce" stroke-width=".92" stroke-linecap="round">${shapes.join('\n')}</g>`;
}

test('库中两块紧凑屏的标记可逐点还原按键后的固件画面', t => {
  if (!existsSync(capture)) return t.skip('先运行 tests/display/plugin.test.mjs 生成面板消息');
  const panels = JSON.parse(readFileSync(capture));
  const oled = symbol(panels.oled[1].displays[0], 0);
  const lcd = symbol(panels.lcd[1].displays[0], oled.bottom - 120);
  const symbols = [oled, lcd];
  const parts = symbols.map(s => s.part);
  const layouts = displayLayout({ parts, omitted: [], wires: [] });
  assert.equal(layouts.size, 2);
  const drawing = symbols.map(s => s.svg + checkFrame(s, layouts.get(s.part.uid)));
  const positions = [...layouts.values()];
  const radius = Math.max(84, ...positions.map(p => Math.abs(p.x) + 76));
  const yMin = Math.min(-12, ...positions.map(p => -p.y - 44));
  const w = 2 * radius, h = Math.max(12 - lcd.bottom, ...positions.map(p => -p.y + 44)) - yMin;
  writeFileSync(preview, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-radius} ${yMin} ${w} ${h}" width="${4 * w}" height="${4 * h}" font-family="sans-serif" fill="none">
<rect x="${-radius}" y="${yMin}" width="${w}" height="${h}" fill="#101a24"/>
${drawing.join('\n')}
</svg>\n`);
});
