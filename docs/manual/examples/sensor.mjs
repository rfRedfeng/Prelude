import assert from 'node:assert/strict'
import { platform } from '../../../src/sensor-sdk/platform.mjs'
import template from '../../../src/sensor-sdk/examples/i2c.json' with { type: 'json' }

const kit = platform()
const def = structuredClone(template)
def.id = 'prelude.demo.temperature'
def.match.mpn = 'DEMO-TEMP'
def.bus.address = 0x49
kit.register(def)

const a = kit.bench(def.id)
const b = kit.bench(def.id)
const read = unit => unit.transact({ address: 0x49, request: [0] })
a.set('temperature', 30.5)
assert.deepEqual(read(a).reply, [0x0b, 0xea])
assert.deepEqual(read(b).reply, [0x08, 0xca])
assert.equal(a.transact({ address: 0x48, request: [0] }).status, 'ignored')
assert.throws(() => a.set('temperature', 200))
console.log(def.id, '实例隔离、错址和量程检查通过')
