import initSim from 'simulide';
import { driver } from './gpio.mjs';

const topic='cosim-chip-trace';
const listener='cosim-native-firmware';
const info=msg=>eda.sys_Message.showToastMessage(msg,'info',3);
const prop=p=>p.getState_OtherProperty() || {};
const parts=()=>eda.sch_PrimitiveComponent.getAll('part',false);
const fail=msg=>{throw Error(msg)};

export function detachChip(){
  eda.sys_MessageBus.publish(topic,'stop');
}
export function traceChip(){
  eda.sys_MessageBus.publish(topic,'trace');
}

// The original U1 remains the owner. Its ports are expanded into the target
// page's 4 output contacts and 3 input contacts. No editable firmware is sent to EDA.
export async function armChip({loadCPU,bytes,input,next}){
  if(eda.sch_Event.isEventListenerAlreadyExist(listener))return info('已绑定本次仿真');
  const ps=await parts();
  const root=ps.find(p=>prop(p).CosimSource);
  if(!root || prop(root)['Cosim Firmware']!=='▶ lights.bin' || ps.length!==32)
    return info('请先从绑定 lights.bin 的原理图更新仿真');
  const keyIds=[22,26,30].map(i=>ps.find(p=>Number(prop(p).CosimSlot)===i)?.getState_PrimitiveId());
  if(keyIds.includes(undefined))return info('缺少输入开关，请重新转换');
  const cpu=await loadCPU();
  let m,solver,task,timer,active=false,closed=false,armed=false;
  const records=[];
  const s={cpu,lamps:[4,5,6,7].map(io=>({io})),level:{0:false,3:false}};
  function stop(reason){
    if(closed)return;
    closed=true;
    active=false;
    clearTimeout(timer);
    task?.cancel();
    eda.sch_Event.removeEventListener(listener);
    cpu.free();
    solver?.stop();
    info(reason);
  }
  function render(){
    const mask=s.lit ? 1<<(s.lit.io-4) : 0;
    const frame=solver.step(mask,[s.level[0],false,s.level[3]]);
    const data=JSON.parse(frame);
    const lights=solver.outputs.map(p=>Number(data[p.led].at(-1)[1]));
    const record='IO0='+Number(s.level[0])+'  IO3='+Number(s.level[3])+'  '+(s.reverse?'←':'→')+'  '+
      (s.lit?'IO'+s.lit.io:'全灭')+'  LED=['+lights.join(',')+']';
    records.push(record);
    if(records.length>10)records.shift();
    eda.sch_SimulationEngine.pushData('STREAM_DATA',frame);
  }
  async function tick(){
    if(!active || closed)return;
    try{
      const here=await eda.sch_PrimitiveComponent.get(root.getState_PrimitiveId());
      if(!here || prop(here).CosimSource!==prop(root).CosimSource)return stop('图页切换，跟踪停止');
      const ids=await eda.sch_SelectControl.getAllSelectedPrimitives_PrimitiveId();
      if(!active || closed)return;
      const i=ids.length===1 ? keyIds.indexOf(ids[0]) : -1;
      if(i>=0){
        eda.sch_SelectControl.clearSelected();
        input(s,[0,1,3][i]);
        render();
        info('U1 · '+records.at(-1));
      } else if(s.level[0] && s.level[3] && Date.now()>=s.next){
        next(s);
        render();
      }
      timer=setTimeout(tick,115);
    }catch(e){stop('跟踪停止 · '+e.message)}
  }
  try{
    m=await initSim({wasmBinary:await bytes('sim.wasm'),locateFile:name=>name,print:()=>{},printErr:()=>{}});
    task=eda.sys_MessageBus.subscribe(topic,cmd=>{
      if(cmd==='stop')stop('已断开 U1');
      if(cmd==='trace')eda.sys_Dialog.showInformationMessage(records.join('\n')||'请先启动并暂停原生仿真','U1 · lights.bin · 最近十次输出');
    });
    eda.sch_Event.addSimulationEnginePullEventListener(listener,'all',(kind,p)=>{
      if(closed)return;
      try{
        if(kind==='SESSION_START'){
          if(solver)fail('已切换仿真会话');
          solver=driver(m,p.netlist);
          info('原生仿真已启动 · 点暂停进入 U1 固件模式');
        }else if(kind==='SESSION_PAUSE' && solver && !active){
          if(!armed){
            s.level[0]=solver.inputs[0].checked;
            s.level[3]=solver.inputs[2].checked;
            input(s);
            armed=true;
          }
          active=true;
          eda.sch_SelectControl.clearSelected();
          render();
          info('U1 正在执行 lights.bin · 点 SW1 开灯、SW3 流水、SW2 换向');
          tick();
        }else if(kind==='SESSION_RESUME'){
          active=false;
          clearTimeout(timer);
          info('已交回官方引擎 · 手动控制');
        }else if(kind==='SESSION_STOP')stop('仿真结束 · 已释放 U1');
      }catch(e){stop('U1 · '+e.message)}
    });
    info('U1 已就绪 · 点击原生运行，再点击暂停进入固件模式');
  }catch(e){stop('加载失败 · '+e.message)}
}
