import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nodesOf } from '../../core/solver/network.ts';
import { voltages } from '../../sensor-sdk/nodal.mjs';

test('DC 和瞬态求解共用节点选择规则，176 脚符号保留引脚并排除未接的 MCU 和传感器脚', () => {
    const pads = Array.from({ length: 174 }, (_, i) => '\0U1.' + (i + 3));
    const controller = { nets: ['', '3V3', 'SIGNAL', ...pads] };
    const sensor = { nets: ['', 'SIGNAL', '\0U2.2'] };
    const resistor = { nets: ['', '3V3', '\0R1.2'] };
    const nodes = nodesOf({ parts: [controller, sensor, resistor], controllers: [{ part: controller }], sensors: [sensor] });
    assert.deepEqual([...nodes], ['3V3', 'SIGNAL', '\0R1.2']);
    assert.deepEqual(controller.nets.slice(3), pads);
    const v = voltages(new Map([['3V3', 3.3]]), nodes, [{ a: '3V3', b: '\0R1.2', r: 1000, drop: 0 }]);
    assert.ok(Math.abs(v.get('\0R1.2') - 3.3) < 1e-6);
});

test('跨过原上限后，分压链仍按同一方向和分压比例求解', () => {
    const rails = new Map([['V', 3.3], ['GND', 0]]);
    for (const count of [128, 129, 512]) {
        const names = Array.from({length: count}, (_, i) => 'tap' + i);
        const path = ['V', ...names, 'GND'];
        const links = path.slice(1).map((b, i) => ({a: path[i], b, r: 1, drop: 0}));
        const result = voltages(rails, new Set(path), links);
        for (const [i, name] of names.entries())
            assert.ok(Math.abs(result.get(name) - 3.3 * (count - i) / (count + 1)) < 1e-6);
    }
    assert.throws(() => voltages(rails, new Set(Array.from({length: 513}, (_, i) => 'N' + i)), []), /512 个未知节点/);
});

test('较大矩阵保留受控源换行后的非零列与独立电流', () => {
    const nodes = new Set(Array.from({length: 130}, (_, i) => 'N' + i));
    const branches = [...nodes].map(a => ({a, b:'GND', r:1000, drop:0}));
    const result = voltages(new Map([['GND', 0]]), nodes, branches,
        [{a:'GND', b:'N0', amps:0.001}],
        [{out:'N1', plus:'N0', minus:'GND', scale:0.002}]);
    assert.ok(Math.abs(result.get('N0') - 1) < 1e-7);
    assert.ok(Math.abs(result.get('N1') - 2) < 1e-7);
});
