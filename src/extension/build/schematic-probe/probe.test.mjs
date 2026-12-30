import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import JSZip from 'jszip';
import {bind} from './bind.mjs';

function fixture() {
  const components = {}, page = [];
  function add(name, part, nets, value, names = {}) {
    const pinInfoMap = {};
    for (const [number, net] of Object.entries(nets))
      pinInfoMap[number] = {number, net, name:names[number] ?? number};
    components[name] = {props:{Designator:name, 'Supplier Part':part, Value:value}, pinInfoMap};
    page.push({getState_UniqueId:()=>name, getState_PrimitiveId:()=>'id-' + name});
  }
  const u = {1:'3V3',2:'3V3',9:'GND',19:'GND'}, labels = {};
  for (const [i, n] of [4,5,6,7].entries()) {
    labels[n-1] = 'IO' + n;
    u[n-1] = 'out' + i;
    add('R' + i,'C23138',{1:'lamp'+i,2:u[n-1]},'330Ω');
    add('D' + i,'C2856703',{1:'GND',2:'lamp'+i},undefined,{1:'K',2:'A'});
  }
  for (const [pin, n] of [[18,0],[17,1],[15,3]]) {
    labels[pin] = 'IO' + n;
    u[pin] = 'key' + n;
    const rail = n === 1 ? 'GND' : '3V3';
    add('S'+n,'C2888427',{1:rail,2:rail,3:u[pin],4:u[pin]});
    add('P'+n,'C25804',{1:u[pin],2:n===1?'3V3':'GND'},'10kΩ');
  }
  add('U','C2934560',u,undefined,labels);
  return {components, page};
}

test('拒绝断线、反接、短路、失配参数、错误主控或跨页', () => {
  for (const damage of [
    c=>c.R0.pinInfoMap[1].net='',
    c=>c.D0.pinInfoMap[2].net='GND',
    c=>c.U.pinInfoMap[3].net='out1',
    c=>c.P1.pinInfoMap[2].net='GND',
    c=>c.R3.props.Value='0Ω',
    c=>c.U.props['Supplier Part']='S3',
    (_,p)=>p.pop(),
  ]) {
    const {components,page}=fixture();
    damage(components,page);
    assert.throws(()=>bind(components,page));
  }
});

test('打包后执行真实固件，模拟编辑器选中、换线、换向、改图和停止', async () => {
  const file = new URL('../../../lab/eda-cosim-lights_v0.0.6.eext',import.meta.url);
  const pkg = await JSZip.loadAsync(readFileSync(file),{checkCRC32:true});
  const {components,page}=fixture();
  let ids=[], scheduled, changed, control, time=0;
  const eda = {
    sys_MessageBus:{
      subscribe:(_,fn)=>{control=fn;return {cancel:()=>control=null};},
      publish:(_,tab)=>control?.(tab),
    },
    sys_FileSystem:{getExtensionFile:name=>({arrayBuffer:()=>pkg.file(name).async('arraybuffer')})},
    sys_Message:{showToastMessage:()=>{}},
    dmt_SelectControl:{getCurrentDocumentInfo:()=>({tabId:'test'})},
    sch_ManufactureData:{getNetlistFile:()=>({text:()=>JSON.stringify({components})})},
    sch_PrimitiveComponent:{getAll:()=>page},
    sch_SelectControl:{
      getAllSelectedPrimitives_PrimitiveId:()=>ids,
      doSelectPrimitives:a=>{ids=a;return true;},
      clearSelected:()=>{ids=[];return true;},
    },
    sch_Event:{isEventListenerAlreadyExist:()=>!!changed,addPrimitiveEventListener:(_,type,fn)=>changed=fn, removeEventListener:()=>changed=null},
  };
  const script = await pkg.file('dist/index.js').async('string');
  const load=()=>runInNewContext(script+';edaEsbuildExportName',{eda,TextDecoder,TextEncoder,
    setTimeout:fn=>scheduled=fn,clearTimeout:()=>scheduled=null,Date:{now:()=>time}});
  const probe=load();
  const tick=async key=>{
    if (key) ids=['id-'+key];
    time+=700;
    await scheduled();
    return ids.join('');
  };
  for(const order of [['D0','D1','D2','D3'],['D1','D0','D2','D3']]){
    assert.deepEqual(Array.from(await probe.startLights()),order);
    assert.equal(await tick('S0'),'id-'+order[0]);
    assert.equal(await tick('S3'),'id-'+order[0]);
    assert.equal(await tick(),'id-'+order[1]);
    assert.equal(await tick('S1'),'id-'+order[1]);
    assert.equal(await tick(),'id-'+order[0]);
    assert.equal(await tick(),'id-'+order[3]);
    assert.equal(await tick('S0'),'');
    await tick('S0');
    if(order[0]==='D0') { await load().stopLights(); await new Promise(r=>setImmediate(r)); }
    else await changed();
    assert.equal(ids.length,0);
    assert.equal(scheduled,null);
    assert.equal(control,null);
    components.U.pinInfoMap[3].net='out1';
    components.U.pinInfoMap[4].net='out0';
  }
});

import {nativeLoop, switchLevel} from './native.mjs';

function nativeSample() {
  const parts=['Rail','Switch','Resistor','Led','Ground'];
  const edges=[['x0-outnod','x1-pinP0'],['x1-switch0pinN','x2-lPin'],['x2-rPin','x3-lPin'],['x3-rPin','x4-Gnd']];
  const item=(type,attrs)=>'<item itemtype="'+type+'" '+attrs+'/>';
  return '<circuit version="test">'+parts.map((type,i)=>item(type,'CircId="x'+i+'" '+
    (i===1?'Poles="1" DT="false" Norm_Close="false" Checked="false"':''))).join('')+
    edges.map(([a,b],i)=>item('Wire','CircId="w'+i+'"')+
      item('Connector','startpinid="'+a+'" endpinid="w'+i+'-lPin"')+
      item('Connector','startpinid="w'+i+'-rPin" endpinid="'+b+'"')).join('')+'</circuit>';
}

test('原生图按端点绑定，拒绝反接、错线、分支和无效的开关事件',()=>{
  const xml=nativeSample(), loop=nativeLoop(xml);
  assert.equal(loop.switchId,'x1');
  assert.equal(loop.ledId,'x3');
  for(const bad of [xml.replace('x3-lPin','x3-rPin'),xml.replace('x3-lPin','other'),xml.replace('DT="false"','DT="true"')])
    assert.throws(()=>nativeLoop(bad));
  const event={updateCirID:'x1',attrInput:'Checked',updateValueStr:'false'};
  assert.equal(switchLevel(loop,event),false);
  assert.equal(switchLevel(loop,{...event,updateCirID:'x2'}),undefined);
  assert.throws(()=>switchLevel(loop,{...event,updateValueStr:'unknown'}));
});

test('附属模式只读原生会话，按开关事件运行包内 C3 固件，停止后解绑',async()=>{
  const pkg=await JSZip.loadAsync(readFileSync(new URL('../../../lab/eda-cosim-lights_v0.0.6.eext',import.meta.url)));
  const events=[];
  let listener;
  const eda={
    sys_FileSystem:{getExtensionFile:name=>({arrayBuffer:()=>pkg.file(name).async('arraybuffer')})},
    sys_Message:{showToastMessage:msg=>events.push(msg)},
    sys_MessageBus:{subscribe:()=>({cancel(){}})},
    sch_Event:{
      isEventListenerAlreadyExist:()=>!!listener,
      addSimulationEnginePullEventListener:(_,kind,fn)=>listener=fn,
      removeEventListener:()=>listener=null,
    },
  };
  const source=await pkg.file('dist/index.js').async('string');
  const probe=runInNewContext(source+';edaEsbuildExportName',{eda,TextEncoder,TextDecoder});
  await probe.attachNative();
  listener('SESSION_START',{netlist:nativeSample()});
  for (const level of [true,false]) listener('COMPONENT_UPDATE',{updateCirID:'x1',attrInput:'Checked',updateValueStr:level});
  listener('SESSION_STOP',{});
  assert.equal(listener,null);
  assert.deepEqual(events.slice(1,4).map(m=>m.match(/IO4=(\d)/)?.[1]),['0','1','0']);
});
