import { bind } from './bind.mjs';

const id = p => p.getState_PrimitiveId();
const name = p => p.getState_Designator();
const key = 'CosimSource';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const parts = () => eda.sch_PrimitiveComponent.getAll('part',false);
const owner = ps => ps.find(p => p.getState_OtherProperty()?.[key]);
const check = (ok, message) => { if (!ok) throw Error(message); };
const pageToken = async () => id((await eda.sch_PrimitiveComponent.getAll()).find(p=>p.getState_ComponentType()==='sheet'));
const editor = () => eda.dmt_EditorControl;

async function readSource() {
  const doc=await eda.dmt_SelectControl.getCurrentDocumentInfo();
  check(doc?.documentType===1,'请在普通原理图上执行转换');
  const file=await eda.sch_ManufactureData.getNetlistFile('lights','JLCEDA');
  const {components}=JSON.parse(await file.text());
  const source=await parts();
  const wiring=bind(components,source);
  const u=Object.values(components).find(c=>c.props.Designator===wiring.mcu);
  check(u?.props['Cosim Firmware']==='▶ lights.bin','请先绑定 C3 灯控固件');
  return {doc,wiring};
}

async function activate(tabId) {
  check(await editor().activateDocument(tabId),'无法切换图页');
  await pause(350);
}

async function target(doc) {
  const tree=await editor().getSplitScreenTree();
  const tabs=tree?.tabs?.filter(t=>t.documentType===9 && t.tabId.endsWith('@'+doc.parentProjectUuid)) || [];
  let empty;
  for(const tab of tabs){
    await activate(tab.tabId);
    const ps=await parts();
    const marker=owner(ps);
    if(marker?.getState_OtherProperty()[key]===doc.uuid)return {tab,ps,marker};
    if(!ps.length && !(await eda.sch_PrimitiveText.getAll()).length) {
      check(!empty,'请只保留一张打开的空白 SimulIDE 目标图');
      empty={tab,ps};
    }
  }
  check(empty,'在本工程新建并打开一张空白 SimulIDE 图页，再回原图点转换');
  await activate(empty.tab.tabId);
  check(!(await parts()).length,'目标图页已变化');
  return empty;
}

// Exact system simulation devices, not the schematic/BOM symbol with a similar name.
const models={
  led:['发光二极管(绿色)_LED(Green)','cab6dd1539ed49678b57e251221004ac','LED'],
  sw:['单刀单掷开关_SPST','98b214c34f07462db36349d7c346c001','SPST'],
  r:['电阻_Resistor','4aba7f4f4a794515b9bc1305a186d3ae','Resistor'],
  v:['单端电压源_Voltage Source(Single DC)','874ecc99edc643edb4368b2c82d3600e','Rail'],
  g:['地_Ground','b40dc5920ed244df9080669db0512e20','Ground'],
};

export function plan({lamps,keys,mcu}){
  const devices=[],connections=[];
  function add(type,ref,x,y,rotation=0,value){
    const index=devices.length;
    devices.push({type,ref,x,y,rotation,value});
    return index;
  }
  const connect=(a,b,pinA=2,pinB=1)=>connections.push([a,pinA,b,pinB]);
  // In the native engine the four SPST contacts stand for high / high-impedance
  // outputs. They are explicitly manual until a firmware driver owns the session.
  for(const [index,lamp] of lamps.entries()){
    const y=550-85*index;
    const power=add('v','V'+(index+1),580,y,180,'3.3V');
    const out=add('sw','IO'+lamp.io,490,y);
    const r=add('r',lamp.resistor,355,y,0,lamp.ohms+'Ω');
    const led=add('led',lamp.name,225,y,180);
    const ground=add('g','GND'+(index+1),140,y-35);
    connect(power,out,1,2);
    connect(out,r,1,2);
    connect(r,led,1,1);
    connect(led,ground);
  }
  for(const [index,k] of keys.entries()){
    const y=550-125*index;
    const v=add('v','V'+(index+5),660,y,0,'3.3V');
    const g=add('g','GND'+(index+5),1030,y-35);
    const sw=add('sw',k.name, k.io===1?935:775,y);
    const r=add('r',k.resistor,k.io===1?775:935,y,0,'10kΩ');
    const [first,last]=k.io===1?[r,sw]:[sw,r];
    connect(v,first,1);
    connect(first,last);
    connect(last,g);
  }
  return {devices,connections,mcu};
}

const refProps = p => p.getState_OtherProperty() || {};
const stage = async () => {
  const page=await pageToken();
  return async()=>check(await pageToken()===page,'已切换页面，停止写入');
};

async function updateDevice(p,item,index,doc,first){
  const props=refProps(p);
  check(props['Sim Model'] && props['SimulIDE Params'],item.ref+' 未绑定动态模型');
  const patch={...props,CosimSlot:String(index),CosimKind:item.type};
  if(index===0)Object.assign(patch,{[key]:doc.uuid,'Cosim Firmware':'▶ lights.bin'});
  if(item.type==='r')patch.Value=item.value;
  if(item.type==='v')patch['Voltage[V]']=item.value;
  if(!first && name(p)===item.ref && Object.keys(patch).every(k=>patch[k]===props[k]))return p;
  const v=await eda.sch_PrimitiveComponent.modify(id(p),{designator:item.ref,otherProperty:patch});
  check(v,'无法更新 '+item.ref);
  return v;
}

export async function transfer(){
  const {doc,wiring}=await readSource();
  const {devices,connections,mcu}=plan(wiring);
  const libraryUuid=await eda.lib_LibrariesList.getSystemLibraryUuid();
  let dest;
  try {dest=await target(doc);}
  catch(e){await activate(doc.tabId);throw e;}
  const {ps,marker,tab}=dest;
  const ensure=await stage();
  const api=eda.sch_PrimitiveComponent,wire=eda.sch_PrimitiveWire;
  const placed=[],added=[],annotations=[],boxes=[],ordered=[];
  if(marker){
    check(ps.length===devices.length && devices.every((d,i)=>ps.some(p=>refProps(p).CosimSlot===String(i)
      && refProps(p).CosimKind===d.type && p.getState_X()===d.x && p.getState_Y()===d.y)),
      '目标布局已改变，请勿覆盖手工修改');
    for(const p of ps){
      const prop=refProps(p);
      if(!prop.CosimLine)continue;
      const [wid,expected]=JSON.parse(prop.CosimLine);
      const line=await wire.get(wid);
      check(line && JSON.stringify(line.getState_Line())===JSON.stringify(expected),'目标导线已修改，停止同步');
    }
  }
  try {
    for(const [i,item] of devices.entries()){
      await ensure();
      const p=ps.find(v=>refProps(v).CosimSlot===String(i)) ||
        await api.create({libraryUuid,uuid:models[item.type][1]},item.x,item.y,undefined,item.rotation,false,false,false);
      check(p,'无法放置 '+item.ref);
      if(!marker)placed.push(id(p));
      ordered.push(await updateDevice(p,item,i,doc,!marker));
    }
    if(!marker){
      const pins=[];
      for(const p of ordered)pins.push(await api.getAllPinsByPrimitiveId(id(p)));
      const point=(idx,n)=>{
        const p=pins[idx].find(q=>q.getState_PinNumber()===String(n));
        return [p.getState_X(),p.getState_Y()];
      };
      for(const [i,[a,pa,b,pb]] of connections.entries()){
        await ensure();
        const from=point(a,pa),to=point(b,pb);
        const line=from[1]===to[1]?[...from,...to]:[...from,to[0],from[1],...to];
        const result=await wire.create(line);
        check(result,'不能连接 '+devices[a].ref+' 和 '+devices[b].ref);
        added.push(id(result));
        const reread=await wire.get(id(result));
        const prop={...refProps(ordered[i]),CosimLine:JSON.stringify([id(result),reread.getState_Line()])};
        check(await api.modify(id(ordered[i]),{otherProperty:prop}),'写入连接映射失败');
      }
      const label=async(x,y,text,size=13,color='#93dbed')=>{
        const v=await eda.sch_PrimitiveText.create(x,y,text,0,color,null,size,true);
        check(v,'标注失败');
        annotations.push(id(v));
      };
      const box=await eda.sch_PrimitiveRectangle.create(425,635,300,410,8,0,'#41959f');
      if(box)boxes.push(id(box));
      await label(450,610,mcu+'   ESP32-C3    /    ▶ lights.bin',17);
      await label(450,248,'GPIO  手动输出     |     输入采样',13);
      await label(138,614,'LED    ·    330 Ω',16);
      await label(783,614,'开关输入    ·    10 kΩ',16);
      for(const [i,k] of wiring.keys.entries())await label(812,522-i*125,'IO'+k.io+'   '+['开关','换向','流水'][i],12);
    }
    await ensure();
    const current=await parts();
    check(current.length===devices.length && current.every(p=>refProps(p)['Sim Model']
      && refProps(p)['SimulIDE Params']) && owner(current),'原生仿真模型不完整');
    check(await eda.sch_Document.save(),'目标图未保存');
    eda.sch_SelectControl.clearSelected();
    return {page:tab.data.simSchematicName,parts:current.length,wires:connections.length,updated:!!marker};
  }catch(e){
    if(!marker){
      await ensure();
      if(annotations.length)await eda.sch_PrimitiveText.delete(annotations);
      if(boxes.length)await eda.sch_PrimitiveRectangle.delete(boxes);
      if(added.length)await wire.delete(added);
      if(placed.length)await api.delete(placed);
    }
    throw e;
  }
}
