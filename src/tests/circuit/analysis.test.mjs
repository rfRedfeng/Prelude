import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PulseMeter, response } from '../../core/analysis/metrics.ts';
import { Communication } from '../../core/analysis/communication.ts';
import { AnalysisCapture, captureOptions } from '../../core/analysis/capture.ts';

test('PWM · ignore partial first period, weight current by duration, invalidate stale pulses',()=>{
 const p = new PulseMeter(1.65);
 for(const row of [[0,3,1],[1,0,0],[2,3,10],[3,3,10],[3.5,3,10],[4,0,0],[12,3,10]])p.push(...row);
 assert.deepEqual(p.read(),{cycles:1,lastEdgeUs:12,peakMa:10,hz:100000,duty:20,meanMa:2});
 p.push(50,3,10);assert.equal(p.read().hz,null);
 p.push(51,null,null);assert.equal(p.read().cycles,0);
});
test('阶跃 · 重复越界、末段回带、截断与悬空',()=>{
 const measure=(values,cut=false)=>response(values.map((v,us)=>({us,v})),1,.05,0,cut);
 const r=measure([1,1.1,.9,1.1,.9,1.1,.9,1]);
 assert.equal(r.oscillating,true);assert.equal(r.recoveryUs,null);
 assert.equal(measure([1,1.2,.95,1,1]).recoveryUs,2);
 assert.equal(measure([1,1.2,.95,1,1],true).recoveryUs,null);
 assert.equal(measure([null,1,1,1]).state,'unknown');
});
test('波形有界、同刻覆盖、阈值事件与无效配置',()=>{
 const nets=new Set(['OUT','GND','SCK']);
 const cfg={modules:['transient'],net:'OUT',ref:'D1',target:3,limitMa:20,intervalUs:1};
 let v=0,ma=0;
 const stream=new AnalysisCapture(captureOptions(cfg,nets),{voltage:()=>v,current:()=>ma});
 for(let i=0;i<10000;i++){v=i;ma=i%2?30:0;stream.push(i)}
 v=0;stream.push(9999,true);
 const r=stream.summary();
 assert.equal(r.count,2048);assert.ok(r.clipped);assert.equal(r.events.length,64);
 assert.equal(stream.points()[0].us,7952);assert.equal(r.latest.v,0);
 for(const extra of [{modules:[]},{modules:['bus'],protocol:'i2c'},{drive:'bad'},{threshold:NaN},{band:0},{intervalUs:1e-8},{net:'GND'}])
  assert.throws(()=>captureOptions({...cfg,...extra},nets));
});
test('I²C · 地址 NACK 告警，读末 NACK 正常，空闲超时单列',()=>{
 const bus=new Communication({protocol:'i2c',threshold:1.65,timeoutUs:100});
 let t=0;
 const push=(d,c)=>bus.push(t++,d*3.3,c*3.3,null);
 function frame(bits){
  push(1,1);push(0,1);
  for(const b of bits){push(+b,0);push(+b,1)}
  push(0,0);push(0,1);push(1,1);
 }
 frame('100010010101001011');frame('100010001');
 bus.push(1000,3.3,3.3,null);
 const r=bus.read();assert.equal(r.count,2);assert.equal(r.errors,1);assert.equal(r.frames[0].error,false);assert.equal(r.timeout,true);
});
test('SPI 与 UART 按仿真边沿采集，解析结果与帧异常分列',()=>{
 const spi=new Communication({protocol:'spi',threshold:1.65,mode:0,cs:'SEL'});
 let t=0;
 for(const b of '10100101'){spi.push(t++,3*b,0,0);spi.push(t++,3*b,3,0)}
 assert.equal(spi.read().frames[0].data,'A5');
 const uart=new Communication({protocol:'uart',threshold:1.65,baud:100000});
 [...'101011010000'].forEach((b,i)=>uart.push(10*i,3*b,null,null));
 assert.equal(uart.read().frames[0].data,'2D');assert.equal(uart.read().errors,1);
});
