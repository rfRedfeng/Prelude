import { nativeLoop, switchLevel } from './native.mjs';
import init, { WasmEmulator } from 'esp-emu';
import { bind } from './bind.mjs';

const stopTopic = 'cosim-sheet-stop';
const tag = 'cosim-sheet-changes';
const toast = text => eda.sys_Message.showToastMessage(text, 'info', 4);
const current = async () => (await eda.dmt_SelectControl.getCurrentDocumentInfo())?.tabId;
const selected = () => eda.sch_SelectControl.getAllSelectedPrimitives_PrimitiveId();
let session;
let starting = false;

async function bytes(name) {
  const file = await eda.sys_FileSystem.getExtensionFile(name);
  if (!file) throw Error('缺少包内文件 ' + name);
  return new Uint8Array(await file.arrayBuffer());
}

// Show one real firmware transition per display interval, independent of UI frame rate.
function advance(s, cycles) {
  const m = s.cpu, start = m.cycles();
  m.run_until(cycles);
  const [out, , enabled] = m.gpio_state();
  if (m.faulted() || m.cycles() - start !== cycles || (enabled & 0x4f0) !== 0x4f0)
    throw Error('固件执行或 GPIO 配置异常');
  s.reverse = !!(out & 1024);
  s.lit = s.lamps.find(lamp => out & (1 << lamp.io));
}
function input(s, io) {
  if (io === 1) {
    s.cpu.gpio_set_input(1, false);
    advance(s, 128);
  } else if (io !== undefined) {
    s.level[io] = !s.level[io];
  }
  s.cpu.gpio_set_input(1, true);
  for (const pin of [0, 3]) s.cpu.gpio_set_input(pin, s.level[pin]);
  advance(s, 128);
  s.next = Date.now() + 600;
}
function next(s) {
  const old = s.lit;
  for (let i = 0; i < 150; i++) {
    advance(s, 1024);
    if (s.lit !== old) {
      s.next = Date.now() + 600;
      return;
    }
  }
  throw Error('固件未切换灯位');
}

async function end(s, reason) {
  if (!s || session !== s) return;
  session = undefined;
  clearTimeout(s.timer);
  s.control?.cancel();
  eda.sch_Event.removeEventListener(tag);
  s.cpu.free();
  if (s.tab === await current()) {
    const ids = await selected();
    if (ids.length === 1 && ids[0] === s.shown) eda.sch_SelectControl.clearSelected();
  }
  toast(reason);
}

async function tick(s) {
  try {
    if (s.tab !== await current()) return end(s, '图页已切换，灯控已停止');
    const ids = await selected();
    if (session !== s) return;
    const key = s.keys.find(k => k.id === ids[0]);
    if (ids.length > 1 || (ids.length && !key && ids[0] !== s.shown))
      return end(s, '已选中其他图元，灯控已停止');
    if (key) {
      input(s, key.io);
      toast(key.name + ' · ' + (s.level[0] ? (s.level[3] ? '流水' : '单灯') : '关灯')
        + (s.reverse ? ' · 反向' : ' · 正向'));
    } else if (s.level[0] && s.level[3] && Date.now() >= s.next) {
      next(s);
    }
    // Selection is transient. Never edit symbols, nets or persistent drawing properties.
    if (ids[0] !== s.lit?.id) {
      if (s.tab !== await current()) return end(s, '图页已切换，灯控已停止');
      if (session !== s) return;
      eda.sch_SelectControl.clearSelected();
      s.shown = s.lit?.id;
      if (s.shown && !await eda.sch_SelectControl.doSelectPrimitives([s.shown]))
        throw Error('无法在图上选中 ' + s.lit.name);
    }
    if (session === s) s.timer = setTimeout(() => tick(s), 100);
  } catch (e) {
    await end(s, '灯控已停止 · ' + e.message);
  }
}

export function activate() {}
export async function startLights() {
  if (starting || session) return toast('灯控已启动');
  starting = true;
  let cpu;
  try {
    const tab = await current();
    if (!tab || (await selected()).length) throw Error('请打开实验图页并点击空白处取消选择');
    if (eda.sch_Event.isEventListenerAlreadyExist(tag)) return toast('灯控已在运行，请先停止');
    const file = await eda.sch_ManufactureData.getNetlistFile('lights', 'JLCEDA');
    const wiring = bind(JSON.parse(await file.text()).components,
      await eda.sch_PrimitiveComponent.getAll('part', false));
    await init({module_or_path: await bytes('cpu.wasm')});
    const fw = await bytes('lights.bin');
    if (tab !== await current()) throw Error('图页已切换');
    cpu = new WasmEmulator('esp32c3');
    cpu.load_default_rom();
    cpu.load_firmware(fw);
    const s = {...wiring, tab, cpu, level: {0: false, 3: false}};
    input(s);
    session = s;
    // The host can run different menu commands in separate JS module instances.
    s.control = eda.sys_MessageBus.subscribe(stopTopic, target => {
      if (target === tab) return end(s, '灯控已停止');
    });
    eda.sch_Event.addPrimitiveEventListener(tag, 'all', () => end(s, '图纸有改动，请重新启动灯控'));
    const [power, reverse, mode] = s.keys;
    toast('直接点图上按键 · ' + power.name + ' 开关 · ' + mode.name + ' 流水 · ' + reverse.name + ' 换向');
    await tick(s);
    return s.lamps.map(l => l.name);
  } catch (e) {
    if (session) await end(session, e.message);
    else cpu?.free();
    toast('启动失败 · ' + e.message);
    return {error: String(e)};
  } finally {
    starting = false;
  }
}
export async function stopLights() {
  if (session) await end(session, '灯控已停止');
  else eda.sys_MessageBus.publish(stopTopic, await current());
}

// One native session, one observer. Do not publish STREAM_DATA over the official solver.
const nativeTag = 'cosim-c3-native-loop';
const detachTopic = nativeTag + '-detach';
export function detachNative() {
  eda.sys_MessageBus.publish(detachTopic, true);
}
export async function attachNative() {
  if (eda.sch_Event.isEventListenerAlreadyExist(nativeTag)) return toast('C3 已在等待或运行');
  let cpu, task, loop, disposed = false;
  const close = reason => {
    if (disposed) return;
    disposed = true;
    task?.cancel();
    eda.sch_Event.removeEventListener(nativeTag);
    cpu?.free();
    toast(reason);
  };
  try {
    await init({module_or_path: await bytes('cpu.wasm')});
    const fw = await bytes('lights.bin');
    task = eda.sys_MessageBus.subscribe(detachTopic, () => close('C3 已断开'));
    const sample = checked => {
      cpu.gpio_set_input(0, checked);
      cpu.gpio_set_input(1, true);
      cpu.gpio_set_input(3, false);
      const state = {cpu, lamps:[{io:4}]};
      advance(state, 128);
      toast('开关' + (checked ? '闭合' : '断开') + ' · C3 输入 IO0=' + Number(checked)
        + ' · 固件输出 IO4=' + Number(!!state.lit) + ' · 灯由官方引擎驱动');
    };
    eda.sch_Event.addSimulationEnginePullEventListener(nativeTag, 'all', (kind, props) => {
      if (disposed) return;
      try {
        if (kind === 'SESSION_START') {
          if (cpu) return close('仿真会话已更换，请重新连接');
          loop = nativeLoop(props.netlist);
          cpu = new WasmEmulator('esp32c3');
          cpu.load_default_rom();
          cpu.load_firmware(fw);
          sample(loop.checked);
        } else if (kind === 'COMPONENT_UPDATE' && loop) {
          const level = switchLevel(loop, props);
          if (level !== undefined) sample(level);
        } else if (kind === 'SESSION_STOP') close('本轮仿真结束 · C3 已断开');
      } catch (error) {
        close('C3 已断开 · ' + error.message);
      }
    });
    toast('C3 已就绪 · 请点原生运行按钮，再点图中开关');
  } catch (error) {
    close('C3 连接失败 · ' + error.message);
  }
}

import {transfer} from './transfer.mjs';
import {armChip} from './trace.mjs';
export {traceChip,detachChip} from './trace.mjs';

export async function syncSimulation(){
  try{
    toast('正在匹配仿真元件，请保持当前工程打开');
    const report=await transfer();
    toast((report.updated?'已更新 ':'已生成 ')+report.page+' · '+report.parts+' 个仿真元件 · '+report.wires+' 组连接');
    return report;
  } catch(e){ toast('转换停止 · '+e.message); return {error:String(e)}; }
}

export async function armFirmware(){
  try {
    await armChip({bytes,input,next,loadCPU:async()=>{
      await init({module_or_path:await bytes('cpu.wasm')});
      const fw=await bytes('lights.bin');
      const cpu=new WasmEmulator('esp32c3');
      cpu.load_default_rom();
      cpu.load_firmware(fw);
      return cpu;
    }});
  } catch(e){toast('U1 · '+e.message)}
}
