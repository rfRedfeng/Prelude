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

test('129 个实际连接的未知节点仍触发求解上限', () => {
    const controller = { nets: ['', ...Array.from({ length: 129 }, (_, i) => 'N' + i)] };
    const nodes = nodesOf({ parts: [controller], controllers: [{ part: controller }], sensors: [] });
    assert.throws(() => voltages(new Map(), nodes, []), /128 个未知节点/);
});
