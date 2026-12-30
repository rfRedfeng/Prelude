// Run as an official EDA invoke code file, only in an empty local test sheet.
const recipe = __CLI__.args;
const api = eda.sch_PrimitiveComponent;
const wires = eda.sch_PrimitiveWire;
const library = await eda.sys_MessageBus.rpcCall('prelude-instrument-library-v1', undefined, 5000);
const system = await eda.lib_LibrariesList.getSystemLibraryUuid();
if (!library || !system) throw new Error('设备库未就绪');
async function guard() {
  const frame = await api.getAllPrimitiveId('sheet', false);
  if (frame?.length !== 1 || frame[0] !== recipe.frame ||
      (await eda.dmt_Project.getCurrentProjectInfo())?.uuid !== recipe.project)
    throw new Error('验收图页或工程已切换');
}
await guard();
if ((await api.getAll()).some(item => item.getState_ComponentType() === 'part') ||
    (await eda.sch_PrimitiveAttribute.getAll()).some(item => item.getState_Key() === 'Relevance'))
  throw new Error('请选择空白的 SimulIDE 验收页');

const parts = [];
const segments = [];
const refs = new Map();
function line(branch, net, from, to) {
  const [a,b] = from, [x,y] = to;
  if (a === x && b === y) return;
  if (a !== x && b !== y) throw new Error('斜向走线 ' + branch);
  segments.push({branch,net,coords:[a,b,x,y]});
}

async function place(spec) {
  await guard();
  const part = await api.create({libraryUuid: spec.addon ? library : system, uuid: spec.uuid},
    spec.x, spec.y, undefined, spec.angle || 0, false, true, true);
  if (!part) throw new Error('放置失败 ' + spec.ref);
  const id = part.getState_PrimitiveId();
  parts.push(id);
  const props = {...part.getState_OtherProperty(), ...spec.addon};
  if (spec.addon) props['Sim Model Path'] = system;
  if (spec.ohms) props.Value = String(spec.ohms) + 'Ω';
  if (/^V[0-9]+$/.test(spec.ref)) props['Voltage[V]'] = '3.3V';
  props.Value ||= spec.addon?.Value || props['Sim Model Title'] || spec.ref;
  await guard();
  if (!await api.modify(id,{designator:spec.ref,otherProperty:props})) throw new Error('位号设置失败 '+spec.ref);
  const pins = await api.getAllPinsByPrimitiveId(id);
  if (!pins?.length) throw new Error('没有引脚 '+spec.ref);
  return Object.fromEntries(pins.map(pin => [pin.getState_PinNumber(), [pin.getState_X(), pin.getState_Y()]]));
}

const createdWires = [];
const captions = [];
let positive = 0, returns = 0;
try {
  for (const spec of recipe.parts) refs.set(spec.ref, await place(spec));
  const nets = new Map();
  for (const spec of recipe.parts) {
    const pads = refs.get(spec.ref);
    const supplyPull = Object.values(recipe.buses).find(bus => bus.pull === spec.ref);
    const resistor = supplyPull && Object.values(pads).sort((a,b) => b[1]-a[1]);
    for (const [number, net] of Object.entries(spec.terminals)) {
      const pin = resistor ? resistor[net === '3V3' ? 0 : 1] : pads[number];
      if (!pin) throw new Error('符号未包含 '+spec.ref+'.'+number);
      if (net !== '3V3' && net !== 'GND') {
        const list = nets.get(net) || [];
        list.push({ spec, pin });
        nets.set(net,list);
        continue;
      }
      const power = net === '3V3', side = pin[0] < spec.x ? -1 : 1;
      const name = power ? 'V'+ ++positive : 'GND'+ ++returns;
      const vertical = !!resistor;
      const [x,y] = pin;
      const target = await place({
        ref:name, uuid:power?recipe.supply.power:recipe.supply.ground,
        x:vertical ? x : x+side*52, y:vertical ? y+40 : y,
        angle:vertical || side === -1 ? 0 : 180,
      });
      const anchor = target['1'];
      const corner = [anchor[0],y];
      line(name,net,pin,corner); line(name,net,corner,anchor);
    }
  }
  for (const [net,points] of nets) {
    const bus = recipe.buses[net];
    if (bus && recipe.classroom) {
      for (const {spec,pin} of points) {
        const [x,y]=pin, branch=net+'_'+spec.ref;
        if(spec.ref===bus.pull){
          const end=[x,y-20];
          line(branch,net,pin,end);
          line(branch,net,end,[x+36,end[1]]);
        }else{
          line(branch,net,pin,[x+(x<spec.x?-60:60),y]);
        }
      }
    }else if (bus) {
      const joints=[];
      for (const {spec,pin} of points) {
        const branch=net+'_'+spec.ref;
        const right=spec.ref!=='U1' && spec.ref!==bus.pull && pin[0]>spec.x;
        // The gyro's CS is on the right while its bus trunk is on the left.
        // Route around its own body to avoid meeting MISO at the opposite pad.
        if(right){
          const edge=[1240,pin[1]], turn=[1240,spec.y-68], joint=[bus.lane,spec.y-68];
          line(branch,net,pin,edge); line(branch,net,edge,turn); line(branch,net,turn,joint);
          joints.push(joint);
        }else{
          const joint=[bus.lane,pin[1]];
          joints.push(joint);
          line(branch,net,pin,joint);
        }
      }
      // Split the backbone at every branch. The native editor must see the
      // same explicit T junctions that the standalone reader derives.
      const ordered=joints.sort((a,b)=>a[1]-b[1]);
      for(let i=1;i<ordered.length;i++) line(net+'_trunk',net,ordered[i-1],ordered[i]);
    }else{
      if(net==='USART1_TX' && points.length===1) {
        const [x,y]=points[0].pin;
        line(net,net,[x,y],[x-47,y]);
        continue;
      }
      if(points.length!==2) throw new Error('两端走线异常 '+net);
      const [a,b]=points.map(item=>item.pin);
      const corner=[b[0],a[1]];
      line(net,net,a,corner);line(net,net,corner,b);
    }
  }
  const records=[];
  for (const step of segments) {
    await guard();
    const wire=await wires.create([step.coords],step.net);
    if(!wire) throw new Error('接线失败 '+step.branch);
    const id=wire.getState_PrimitiveId();
    createdWires.push(id);
    records.push({...step,id});
  }
  if(recipe.classroom){
    for(const [x,y,title] of [
      [190,705,'主控与验收灯'], [632,744,'I²C · 光照、气压与 OLED'],
      [662,351,'SPI · 陀螺仪与外置 Flash'], [267,377,'单线 · DHT11'],
      [112,516,'D1 I²C / D2 单线 / D3 陀螺仪 / D4 Flash'],
    ]){
      await guard();
      const label=await eda.sch_PrimitiveText.create(x,y,title,0,'#263547',null,11,true);
      if(!label)throw Error('标题放置失败 '+title);
      captions.push(label.getState_PrimitiveId());
    }
  }
  return {frame:recipe.frame,parts:parts.length,wires:records};
}catch(error){
  await guard();
  if(captions.length) await eda.sch_PrimitiveText.delete(captions);
  if(createdWires.length) await wires.delete(createdWires);
  if(parts.length) await api.delete(parts);
  throw error;
}
