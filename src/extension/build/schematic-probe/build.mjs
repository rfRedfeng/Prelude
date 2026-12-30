import {build} from 'esbuild';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync, copyFileSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {packageExtension} from '../utils.ts';

const root = resolve(import.meta.dirname, '../..');
const lab = resolve(root, '../lab');
const src = resolve(lab, 'spice-mcu');
const out = resolve(lab, 'eda-cosim-lights_v0.0.6.eext');
const files = {
  'emu/esp_emu.js': '693a81d2bd32d68bef108ff2b5e833950abfc5da4cc9feefecb94ac69130506d',
  'emu/esp_emu_bg.wasm': 'aa821b374753aa967163956c3554309bb265621bc3eace8a94631058f7c67a94',
  'leds.bin': '987fa6da30caee3c70b5b4b931c1698420fa242387860ccc73a4746a883e0e24',
};
for (const [name, hash] of Object.entries(files)) {
  if (createHash('sha256').update(readFileSync(resolve(src, name))).digest('hex') !== hash)
    throw Error('校验失败 ' + name);
}
const dir = mkdtempSync(resolve(lab, 'lights-'));
try {
  mkdirSync(resolve(dir,'images'));
  for (const f of ['.edaignore','LICENSE','images/logo.png']) copyFileSync(resolve(root,f),resolve(dir,f));
  copyFileSync(resolve(src,'emu/LICENSE'),resolve(dir,'ESP-EMU-LICENSE'));
  copyFileSync(resolve(src,'emu/esp_emu_bg.wasm'),resolve(dir,'cpu.wasm'));
  copyFileSync(resolve(src,'leds.bin'),resolve(dir,'lights.bin'));
  writeFileSync(resolve(dir,'NOTICE.txt'),'Local evaluation. Includes esp-emulator v1.2.0 (https://github.com/espressif/esp-emulator) and a custom ESP32-C3 teaching image.');
  const base = JSON.parse(readFileSync(resolve(root, 'extension.json')));
  writeFileSync(resolve(dir,'extension.json'), JSON.stringify({...base,
    name:'eda-cosim-lights', displayName:'原理图灯控实验', version:'0.0.6',
    uuid:'39231b6c51014dc0bc7e2d13e4044dec', publisher:'EDA-Cosim',
    engines:{eda:'^4.1.0'}, description:'在 SimulIDE 图页将单灯实验的开关映射到 C3 固件，原生灯由官方引擎驱动。普通图页保留选中测试。',
    headerMenus:{sch:[{id:'cosimLights',title:'图上仿真',menuItems:[
      {id:'startLights',title:'运行灯控',registerFn:'startLights'},
      {id:'stopLights',title:'停止灯控',registerFn:'stopLights'},
    ]}],simulationSchematicSimulIDE:[{id:'cosimNative', title:'C3 联动',menuItems:[
      {id:'attachNative',title:'监听下次仿真',registerFn:'attachNative'},
      {id:'detachNative',title:'断开 C3',registerFn:'detachNative'},
    ]}]},
  },null,2));
  await build({entryPoints:[resolve(import.meta.dirname,'main.mjs')],bundle:true,platform:'browser',
    alias:{'esp-emu':resolve(src,'emu/esp_emu.js')},define:{'import.meta.url':'undefined'},
    format:'iife',globalName:'edaEsbuildExportName',outfile:resolve(dir,'dist/index.js')});
  await packageExtension(dir,out);
  console.log(createHash('sha256').update(readFileSync(out)).digest('hex'),out);
} finally {
  rmSync(dir,{recursive:true,force:true});
}
