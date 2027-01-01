import assert from 'node:assert/strict';
import test from 'node:test';
import { probeMarkers } from '../../src/probe-markers.ts';

function render(patch={}) {
	const groups = new Map([['#ff4141',[{type:'existing'}]]]);
	const key = probeMarkers({x:80,y:-100,v:3.3,ma:3.823,pinned:false,...patch},groups);
	assert.deepEqual(groups.get('#ff4141'),[{type:'existing'}]);
	groups.delete('#ff4141');
	return {key,groups,marks:[...groups.values()].flat()};
}

test('气泡跟随测点，尾线、底框和固定样式均复用临时标记层',()=>{
	const {key,marks} = render();
	assert.deepEqual(marks.find(m=>m.type==='rectangle'),{type:'rectangle',left:92,right:192,bottom:-88,top:-46});
	assert.ok(marks.some(m=>m.startX===80 && m.startY===-100 && m.endX===92 && m.endY===-88));
	assert.equal(render({reference:'GND'}).key,key);
	for (const patch of [{reference:'X'},{x:0},{pinned:true},{vertical:true},{ma:-3.823}])
		assert.notEqual(render(patch).key,key);
	assert.notDeepEqual(render({pinned:true}).groups,render().groups);
	assert.deepEqual(render({x:NaN}).marks,[]);
});

test('导线电流箭头按水平、垂直和正负方向绘制，无读数不显示箭头',()=>{
	for (const vertical of [false,true]) {
		for (const ma of [-1,1]) {
			const {marks} = render({ma,vertical});
			const endX=101+(vertical?0:5*ma), endY=-76+(vertical?5*ma:0);
			assert.equal(marks.filter(m=>m.endX===endX && m.endY===endY).length,3);
		}
	}
	assert.equal(render({ma:null}).key,render({ma:NaN}).key);
	assert.notEqual(render({ma:null}).key,render({ma:0}).key);
	assert.ok(render({ma:null}).marks.length<render({ma:1}).marks.length);
});

test('极端数值和小数位数均受控，气泡内不会出现非法坐标或遮住单位',()=>{
	for (const n of [null,Infinity,Number.MAX_VALUE,Number.MIN_VALUE,0,0.00001,-0.123456,9.9996,-9876.6]) {
		const {groups,marks} = render({ma:n,v:n});
		assert.ok(marks.length<150);
		for (const group of [...groups.values()].slice(-2)) {
			for (const m of group) {
				assert.equal(m.type,'line');
				for (const x of [m.startX,m.endX]) assert.ok(x>=96 && x<=186);
				for (const y of [m.startY,m.endY]) assert.ok(y>=-82 && y<=-52);
			}
		}
	}
});
