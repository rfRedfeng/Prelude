// The separate, local solver is used only while the editor's standard solver is paused.
// Match each contact by its connected rail, resistor and optional LED, not a display name.
export function gpioModel(xml) {
  const items=Array.from(xml.matchAll(/<item\s+([^>]+)>/g), m=>
    Object.fromEntries(Array.from(m[1].matchAll(/([\w]+)="([^"]*)"/g),v=>[v[1],v[2]])));
  const types=type=>items.filter(i=>i.itemtype===type);
  const switches=types('Switch');
  if(switches.length!==7 || types('Led').length!==4 || types('Rail').length!==7)
    throw Error('需要由 P1 转换的完整 C3 灯控图');
  const adjacency=new Map();
  const node=pin=>pin.split('-').slice(0,2).join('-');
  for(const {startpinid:a,endpinid:b} of types('Connector')){
    for(const [u,v] of [[node(a),node(b)],[node(b),node(a)]]){
      if(!adjacency.has(u))adjacency.set(u,new Set());
      adjacency.get(u).add(v);
    }
  }
  const ports=switches.map(s=>{
    const seen=new Set([s.CircId]);
    for(const id of seen)for(const peer of adjacency.get(id)||[])seen.add(peer);
    const pick=type=>types(type).filter(i=>seen.has(i.CircId));
    if(['Switch','Ground','Rail','Resistor'].some(k=>pick(k).length!==1)||pick('Led').length>1)
      throw Error('仿真图存在断线、短路或未识别支路');
    return {id:s.CircId,led:pick('Led')[0]?.CircId,checked:s.Checked==='true'};
  });
  const inputs=ports.filter(p=>!p.led),outputs=ports.filter(p=>p.led);
  if(inputs.length!==3||outputs.length!==4)throw Error('无法识别输入和输出');
  return {inputs,outputs};
}

export function driver(m,xml) {
  const {inputs,outputs}=gpioModel(xml);
  if(m.ccall('loadCircuitFromFile','number',['string','string'],['sheet.sim',xml])!==0)
    throw Error('官方内核加载转换图失败');
  m._startSimulation();
  function set(p,value){
    // In 1.10.1 Checked is a switch gesture. Sending it twice toggles twice.
    if(p.checked===value)return;
    const {id}=p;
    if(!m.ccall('updateCircuitData','number',['string','string','string'],[id,'Checked',String(value)]))
      throw Error('仿真触点驱动失败 '+id);
    p.checked=value;
  }
  return {inputs,outputs,
    step(mask,levels){
      outputs.forEach((p,i)=>set(p,!!(mask&(1<<i))));
      inputs.forEach((p,i)=>set(p,levels[i]));
      for(let i=0;i<12;i++)m._stepSimulation();
      const frame=m.ccall('getSimulationData','string',[],[]);
      const data=JSON.parse(frame);
      if(!outputs.every(o=>Number.isFinite(Number(data[o.led]?.at(-1)?.[1]))))throw Error('原生灯数据不完整');
      return frame;
    },
    stop(){m._stopSimulation()},
  };
}
