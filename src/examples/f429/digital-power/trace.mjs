// Re-run the same switching circuit as buck.case.json. One observation
// every PWM period shows the control loop, not switching ripple.
import { readFileSync } from 'node:fs';
import { createAssembler } from '../../../core/api/index.ts';
import { fixture } from './circuit.mjs';

const { circuit, models, firmware } = fixture();
const asset = name => readFileSync(new URL('../../../lab/stm32-f4/' + name, import.meta.url));
const s = await createAssembler({ models }).createSession({ circuit, firmware, asset });
const { steps } = JSON.parse(readFileSync(new URL('buck.case.json', import.meta.url)));
const samples = [];
try {
  let us = 0;
  for (const step of steps) {
    for (const input of step.inputs) s.setInput(input);
    const end = us + step.us;
    while (us < end) {
      us = Math.min(us + 25, end);
      s.advanceTo(us);
      const state = s.observe();
      const r = state.controllers.U1.registers;
      samples.push({ ms: us / 1000, v: state.loads.find(row => row.ref === 'R5').drop,
        duty: 100 * r['TIM3.CCR3'] / 400, adc: r['ADC1.DR'] });
    }
  }
} finally { s.stop(); }
if (!process.argv.includes('--svg')) {
  console.log(JSON.stringify(samples));
} else {
  // Display the two disturbances on a shared time axis, enlarged after startup.
  const chart = samples.filter(p => p.ms >= 12);
  const x = ms => 82 + (ms - 12) * 32;
  const vy = v => 234 - (v - 2.5) * 560;
  const dy = duty => 450 - (duty - 60) * 5;
  const series = (key, y) => chart.map(p => x(p.ms).toFixed(1) + ',' + y(p[key]).toFixed(1)).join(' ');
  const text = (u, v, label, attrs = '') => '<text x="' + u + '" y="' + v + '" ' + attrs + '>' + label + '</text>';
  const line = (u, v, a, b, color = '#d6e1eb', dash = '') =>
    '<path d="M' + u + ' ' + v + 'L' + a + ' ' + b + '" stroke="' + color + '" stroke-dasharray="' + dash + '"/>';
  const out = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1040" height="610" viewBox="0 0 1040 610" role="img" aria-labelledby="title desc">',
    '<title id="title">F429 数字降压电路的负载与输入阶跃</title>',
    '<desc id="desc">上图为 R5 两端电压，下图为 TIM3 比较寄存器的占空比指令。16 ms 接入 100 mA 负载，26 ms 将输入升至 6 V。</desc>',
    '<rect width="1040" height="610" fill="#f7fafc" rx="18"/>',
    '<g font-family="system-ui, sans-serif" font-size="17" fill="#34485e">',
    text(28, 41, 'F429  ·  数字降压闭环', 'font-size="24" font-weight="700" fill="#122c46"'),
    text(980, 41, '目标 2.50 V   /   40 kHz PWM   /   每 25 µs 采样', 'text-anchor="end"'),
    text(26, 89, '输出电压  V', 'fill="#007969" font-weight="700"'),
    text(26, 365, 'PWM 指令  %', 'fill="#2659af" font-weight="700"'),
    '<rect x="82" y="211.6" width="896" height="44.8" fill="#d6f4e9"/>',
  ];
  for (let ms = 12; ms <= 40; ms += 4) {
    out.push(line(x(ms), 114, x(ms), 346), line(x(ms), 377, x(ms), 525),
      text(x(ms), 551, ms, 'text-anchor="middle"'));
  }
  for (const v of [2.3, 2.4, 2.5, 2.6, 2.7])
    out.push(line(82, vy(v), 978, vy(v), v === 2.5 ? '#739c91' : '#d6e1eb'),
      text(66, vy(v) + 6, v.toFixed(1), 'text-anchor="end"'));
  for (const duty of [45, 55, 65, 75])
    out.push(line(82, dy(duty), 978, dy(duty)), text(66, dy(duty) + 6, duty, 'text-anchor="end"'));
  for (const [ms, label] of [[16, '16 ms   接入 100 mA 负载'], [26, '26 ms   输入从 5 V 升至 6 V']])
    out.push(line(x(ms), 95, x(ms), 525, '#c77929', '6 5'), text(x(ms) + 8, 89, label, 'fill="#934a11"'));
  out.push('<g fill="none" stroke-linejoin="round" stroke-width="2.5">',
    '<polyline stroke="#007969" points="' + series('v', vy) + '"/>',
    '<polyline stroke="#2659af" points="' + series('duty', dy) + '"/></g>');
  const sag = chart.reduce((a, b) => a.v < b.v ? a : b);
  const rise = chart.reduce((a, b) => a.v > b.v ? a : b);
  for (const p of [sag, rise]) {
    out.push('<circle cx="' + x(p.ms) + '" cy="' + vy(p.v) + '" r="5" fill="#007969"/>',
      text(x(p.ms) + 24, vy(p.v) + 6, p.v.toFixed(3) + ' V', 'fill="#005249" font-weight="700"'));
  }
  out.push(text(82, 589, '绿色区域为 2.50 V ± 0.04 V   ·   离线仿真采样'),
    text(978, 589, '仿真时间  ms', 'text-anchor="end"'), '</g></svg>');
  console.log(out.join('\n'));
}
