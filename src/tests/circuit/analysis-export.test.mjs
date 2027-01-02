import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportReport } from '../../core/analysis/export.ts';

function sample(id, net = 'OUT') {
  const points = [{us:0,v:1,ma:-1.2345678901},{us:2,v:null,ma:null},{us:4,v:2,ma:0}];
  const summary = {
    version:'1.0.0',runId:id,sheetVersion:'A',us:4,count:points.length,options:{
      modules:['static','transient'],net,negative:'GND',intervalUs:2,threshold:1.65,band:.05,
    },events:[],sweep:[],warnings:[],parts:[],firmware:[],
  };
  return {summary,points};
}

test('JSON 保留全部基线、原始精度、空读数，禁止未登记格式', () => {
  const report = {...sample('run.2'),baseline:sample('run.1')};
  const before = structuredClone(report);
  const {format,content} = exportReport(report,'json');
  assert.equal(format,'json');
  assert.deepEqual(JSON.parse(content),before);
  assert.throws(() => exportReport(report,'pdf'), /导出/);
  assert.deepEqual(report,before);
});

test('CSV 逐组保存实际时刻和单位，空值留空，防止网络名被解释为公式', () => {
  const report = {...sample('run.2','  =SUM(1,"2")'),baseline:sample('@bad')};
  report.baseline.points = [{us:13,v:0}];
  const {content} = exportReport(report,'csv');
  const rows = content.trimEnd().split('\r\n');
  assert.equal(rows.length,5);
  assert.match(rows[0],/time_us,voltage_v,current_ma/);
  assert.ok(rows[1].includes("\"'  =SUM(1,\"\"2\"\")\""));
  assert.ok(rows[1].includes(',0,1,-1.2345678901,'));
  assert.ok(rows[2].includes(',2,,,,'));
  assert.ok(rows[4].includes("\"baseline\",\"'@bad\""));
  assert.ok(rows[4].includes(',13,0,'));
});

test('HTML 全离线，保留断点、基线、扫描、通信、固件和事件，转义图纸内容', () => {
  const report = {...sample('run.2','</title><script>alert(1)</script>'),baseline:sample('run.1')};
  const alert = '<img src="x" onerror=alert(1)>';
  Object.assign(report.summary,{
    clipped:true, events:[{us:2,ref:'EL1',message:alert}],
    firmware:[{ref:'U1',profile:'demo',name:'buck.hex'}],
    branches:[{ref:'R1',path:'1 → 2',drop:0,ma:0,mw:0,status:alert}],
    sweep:[{ref:'EL1',name:'value',value:100,startUs:0,endUs:4,v:2,min:1,max:2}],
    bus:{protocol:'i2c',count:1,errors:1,idleUs:0,frames:[{us:1,endUs:2,label:'传感器',data:alert,check:'NACK'}]},
  });
  const before = structuredClone(report);
  const {content} = exportReport(report,'html');
  assert.doesNotMatch(content,/<script|<img|<link|https?:|NaN|undefined/);
  assert.match(content,/&lt;script&gt;/);
  assert.match(content,/&lt;img src=&quot;x&quot;/);
  assert.match(content,/stroke="#4068bf"/);
  assert.match(content,/stroke="#007a65"/);
  assert.match(content,/M90\.00 208\.00h0M860\.00 20\.00h0/);
  for (const item of ['run.1','run.2','支路快照','NACK','事件','扫描结果','buck.hex','覆盖早期记录'])
    assert.ok(content.includes(item), item);
  assert.deepEqual(report,before);
});

test('浮空、单点或常量信号没有人为补零或虚构样本', () => {
  const report = sample('run');
  report.points = [{us:12,v:null}];
  assert.doesNotMatch(exportReport(report,'html').content,/<svg/);
  report.points[0].v = 0;
  assert.match(exportReport(report,'html').content,/M475\.00 114\.00h0/);
});
