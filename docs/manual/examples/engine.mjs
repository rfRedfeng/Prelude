import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createEnvironment, createAssetReader } from '../../../src/kernel/sdk.ts'
import { hardware } from '../../../src/kernel/stm32f1/hal/index.ts'

const env = createEnvironment()
const base = hardware()
env.installProcessor(base)
const backend = base.backend
const traced = {
  id: 'prelude.demo.f103.trace',
  supports: target => target === base.target.id,
  async boot(target, image, read) {
    console.log('启动', target, image.byteLength, 'B')
    return backend.engine.boot(target, image, read)
  },
}
env.installBackend(base.device.id, { ...backend, engine: traced })
assert.equal(env.targets.get(base.device.id).engine, backend.engine.id)
assert.throws(() => env.processors.get(traced.id, 'unknown'))

// 最小 F103 镜像，含初始栈顶、复位向量和一条原地跳转指令。
const bytes = Uint8Array.of(0, 0x50, 0, 0x20, 9, 0, 0, 8, 0xfe, 0xe7)
const mcu = { uid: 'U1', profile: base.device.id }
const image = env.targets.bind(mcu, 'loop.bin', bytes)
const start = reader => env.targets.start(mcu, image, reader, traced.id)

await assert.rejects(start(async () => { throw Error('缺少引擎') }), /缺少引擎/)
if (process.argv[2]) {
  const id = 'stm32f103.wasm'
  const inputs = await readFile(new URL('../../../src/REBUILD-INPUTS.sha256', import.meta.url), 'utf8')
  const record = inputs.split(/\r?\n/).find(s => s.endsWith("  lab/debug-engines/" + id))
  assert.ok(record, "缺少 F103 引擎摘要")
  const sha256 = record.split(" ")[0]
  const chip = await start(createAssetReader([{ id, sha256 }], () => readFile(process.argv[2])))
  try {
    chip.run(1)
    assert.equal(chip.cycles(), 1)
    console.log('已执行一个周期')
  } finally {
    chip.free()
  }
} else {
  console.log('登记与缺资源检查通过，未运行 Wasm')
}
