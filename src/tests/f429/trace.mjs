// Check the same firmware and observation points as the plugin. Symbols and disassembly must be from
// the same build as the image, and every frame comes from a live solver step.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHost } from '../../cli/assembly.mjs';
import { experiment } from '../../cli/input.mjs';
import { verify } from '../../verification/index.mjs';

const lab = new URL('../../lab/stm32-f4/', import.meta.url);
const root = fileURLToPath(lab);
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const labels = {
  reset: '复位入口', sum_written: '加法写回', max_written: '最大值写回', copy_returned: 'C 字符串返回',
  sum5: '第五个参数入栈', about_to_return: '比较标志', sum_returned: '五数相加',
  before_svc: '执行 SVC 前', supervisor: '进入异常处理', finished: '异常返回',
};
const addresses = [0x20000040, 0x20002000, 0x20002004];

export function lesson(variant = 'normal') {
  if (!['normal', 'open', 'one-output', 'corrupt'].includes(variant)) throw Error('未知练习');
  const image = variant === 'open' ? 'normal' : variant;
  const circuit = JSON.parse(read('../../examples/f429/circuit.json'));
  if (variant === 'open') circuit.parts.find(p => p.uid === 'D1').terminals.K = null;
  return { image, data: { circuit, assets: JSON.parse(read(new URL(image + '.assets.json', lab))),
    case: JSON.parse(read('../../examples/f429/course.case.json')) } };
}

export async function trace(variant) {
  const { data, image } = lesson(variant);
  const symbols = new Map(), disassembly = new Map();
  for (const line of read(new URL(image + '.nm', lab)).split('\n')) {
    const [address, , name] = line.split(/\s+/);
    if (Object.hasOwn(labels, name)) symbols.set(parseInt(address, 16), name);
  }
  for (const line of read(new URL(image + '.dis', lab)).split('\n')) {
    const match = line.match(/^\s*([0-9a-f]+):\s+([^@]+)/);
    if (match) disassembly.set(parseInt(match[1], 16), match[2].trim().replace(/\s+/g, ' '));
  }
  const session = await createHost().app.createSession(experiment(data, root));
  const frames = [], checkpoints = {};
  let accesses = [];
  try {
    const window = addresses.map(address => ({ uid: 'U1', address, bytes: 4 }));
    for (let step = 0; step < 2048; step++) {
      const sample = session.observe(window);
      const { registers: all, ports } = sample.controllers.U1;
      const keys = ['PC', 'SP', 'LR', 'xPSR', 'IPSR', 'CONTROL', 'GPIOB.MODER', 'GPIOB.ODR',
        ...Array.from({length: 13}, (_, i) => 'R' + i)];
      const regs = Object.fromEntries(keys.map(k => [k, all[k]]));
      const symbol = symbols.get(regs.PC);
      if (symbol) checkpoints[symbol] = step;
      const next = disassembly.get(regs.PC);
      if (!next) throw Error('找不到当前指令，请重新构建固件及其符号表');
      const stack = session.observe([{ uid: 'U1', address: regs.SP, bytes: 4 },
        { uid: 'U1', address: regs.SP + 24, bytes: 4 }]).memory.map(m => m.value);
      frames.push({ step, accesses, time: sample.timeUs, regs, symbol, next, stack, memory: sample.memory.map(m => m.value),
        pins: [ports[16], ports[17]], currents: [sample.currentsMA.D0, sample.currentsMA.D1] });
      if (symbol === 'finished') break;
      const result = session.stepInstruction('U1');
      accesses = result.accesses ?? [];
      if (result.executed !== 1) throw Error('本练习应当每步执行一条指令');
    }
  } finally { session.stop(); }
  if (Object.keys(labels).some(k => !Object.hasOwn(checkpoints, k))) throw Error('未经过全部观测点，请检查构建');
  const report = await verify(data, { root });
  return { variant, frames, checkpoints, status: report.status, first: report.firstDifference };
}
