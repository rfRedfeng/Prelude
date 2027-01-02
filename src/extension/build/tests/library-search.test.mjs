import assert from 'node:assert/strict';
import test from 'node:test';
import { lab, logic, scope, instrumentProperties } from '../../src/instrument-library.ts';
import { labParts } from '../../src/lab-parts.ts';
import { readAnalyzer } from '../../src/analyzer-device.ts';
import { readScope } from '../../src/scope-device.ts';

test('Prelude 器件与符号的公开名称、标签、属性搜索和分页一致', async () => {
	const { device, symbol } = lab.providers('system');
	const { count, lists } = await device.getList({ query: { wd: 'Prelude' }, pageSize: 1000 });
	assert.equal(count, labParts.length + 2);
	assert.equal(lists.length, count);
	assert.equal(new Set(lists.map(d => d.uuid)).size, count);
	for (const row of lists) {
		assert.match(row.name, /^Prelude /);
		assert.equal(row.name, row.symbol.name);
		assert.equal(row.name, row.attributes.Name);
		assert.equal(row.value, row.attributes.Value);
		assert.equal(row.attributes.品牌, 'Prelude');
		for (const field of ['器件型号', '用途', '接口类型']) {
			assert.ok(row.attributes[field]?.trim());
			assert.ok(row.attributes.标签.includes(row.attributes[field]));
		}
		assert.equal((await device.getDetail(row.name)).uuid, row.uuid);
		assert.equal((await symbol.getDetail(row.name)).uuid, row.symbol.uuid);
	}
	for (const provider of [device, symbol]) {
		const query = async wd => (await provider.getList({ query: { wd } })).lists.map(row => row.name);
		assert.deepEqual(await query('MAPLEN  示波器  PWM'), [scope.name]);
		assert.deepEqual(await query('I2C 逻辑分析仪'), [logic.name]);
		assert.deepEqual(await query('SHT31 I²C'), await query('i2c  温湿度 SHT31'));
		assert.ok((await query('I2C oled 128x64')).some(name => name.includes('SSD1306')));
		assert.deepEqual(await query('SPI 光照 BH1750'), []);
		const page = await provider.getList({ query: { wd: 'Prelude' }, pageSize: 1, page: 2 });
		assert.equal(page.totalPage, count);
		assert.equal(page.lists[0].name, lists[1].name);
	}
	const attrs = { 品牌: 'Prelude', 接口类型: 'I2C', 器件型号: 'BH1750' };
	const filtered = await device.getList({ query: { attributes: attrs } });
	assert.equal(filtered.count, 1);
	assert.match(filtered.lists[0].name, /BH1750/);
	assert.equal((await device.getList({ query: { attributes: { ...attrs, 接口类型: 'SPI' } } })).count, 0);
});

test('仪器仅接受当前库的名称和端子，旧库标识与转接头不能冒充仪器', async (t) => {
	const { device, symbol } = lab.providers('system');
	const saved = globalThis.eda;
	t.after(() => { globalThis.eda = saved; });
	for (const [spec, label, alias, read] of [
		[logic, 'Prelude LA4 四通道逻辑分析仪', 'EDA-Cosim-LA4-v1', readAnalyzer],
		[scope, 'Prelude SC4 四通道示波器', 'EDA-Cosim-SC4-v1', readScope],
	]) {
		const row = await device.getDetail(spec.deviceId);
		assert.equal(row.name, label);
		assert.equal(row.attributes.Value, row.attributes['Prelude Port']);
		assert.equal(row.attributes.Value, label);
		assert.equal(await device.getDetail(alias), undefined);
		assert.equal(await symbol.getDetail(alias), undefined);
		assert.equal((await device.getList({ query: { listByTitles: [alias] } })).count, 0);
		const source = await row.symbol.data.text();
		assert.ok(source.includes(label + '.1'));
		assert.ok(!source.includes(alias));
		const props = instrumentProperties(spec, 'system');
		const component = {
			getState_PrimitiveId: () => 'test',
			getState_Designator: () => spec.prefix + '1',
			getState_OtherProperty: () => ({ ...props }),
		};
		globalThis.eda = { sch_PrimitiveComponent: {
			getAllPinsByPrimitiveId: () => spec.pins.map(({ name, x, y }, i) => ({
				getState_PinNumber: () => String(i + 1), getState_PinName: () => name,
				getState_X: () => x, getState_Y: () => y,
			})),
			get: () => component,
		} };
		assert.equal((await read(component)).pins.length, 5);
		for (const invalid of [alias, 'C138801', spec === logic ? scope.name : logic.name]) {
			props['Prelude Port'] = invalid;
			await assert.rejects(read(component), /身份/);
		}
	}
});

test('器件和符号同序，基础回路在首页，LED、OLED、按钮与输入电源可直接检索', async () => {
	const { device, symbol } = lab.providers();
	for (const provider of [device, symbol]) {
		const list = await provider.getList({pageSize:20});
		assert.deepEqual(list.lists.slice(0,3).map(p => p.name), ['Prelude 电阻','Prelude 绿光 LED','Prelude 交互开关']);
		assert.ok(list.lists.every(p => !p.classification[0].includes('调试')));
		const order = (await provider.getClassificationTree()).map(c=>c.name);
		assert.deepEqual(order.slice(0,3), ['基础电路','电源','主控 · 完整封装']);
		for (const [wd, name] of [['LED','绿光 LED'], ['oled','SSD1306 OLED 128×64'], ['按钮','交互开关'], ['直流电源','DC IN']]) {
			const rows = await provider.getList({query:{wd}});
			assert.deepEqual(rows.lists.map(p=>p.name), ['Prelude '+name]);
		}
	}
});
