import { platform } from '../../sensor-sdk/platform.mjs';
// Node 24 离线对照，使用本地已解包的上游 Web Worker、模型和测试固件。
// Node 工作线程只负责适配 Worker 消息接口，客户端无需安装 Node。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { setTimeout as delay } from 'node:timers/promises';

import { models } from './网表选型样例.mjs';

const base = new URL('../../lab/single-package-experiment/up/', import.meta.url);
const file = (path) => readFileSync(new URL(path, base));
const workerModule = new URL('part-worker.js', base);
const workerCode = `
const {parentPort} = require('node:worker_threads');
globalThis.postMessage = (data, transfer) => parentPort.postMessage(data,transfer);
globalThis.onmessage = null;
import(${JSON.stringify(workerModule.href)}).then(()=>{
  parentPort.on('message', data=>globalThis.onmessage({data}));
});`;

export async function runSensor({ pins, addr, modelRef, binding, controller }, wrong) {
  const model = models.find((m) => m.id === modelRef);
  assert.equal(model?.file, 'sht31.wasm');
  assert.ok(model.allowedAddressesForPilot.includes(addr));
  const binary = file(model.file);
  assert.equal(createHash('sha256').update(binary).digest('hex'), model.sha256);
  const { default: init, WasmEmulator } = await import(new URL('pkg/esp_emu.js', base));
  const { CosimPump, unpackFrame } = await import(new URL('cosim.js', base));
  const { default: pb } = await import(new URL('vendor/esp_cosim_pb.js', base));
  await init({ module_or_path: file('pkg/esp_emu_bg.wasm') });
  let cpu;
  const worker = new Worker(workerCode, { eval: true });
  const { port1, port2 } = new MessageChannel();
  const pending = new Set(),
    temperatures = [];
  // 该实验的总线和复位由上游泵和 CPU 管理，不接受旁路事务。
  const driver = {
    set(name, value) {
      assert.equal(name, 'temperature');
      worker.postMessage({ type: 'input', kind: 'set:temperature=' + value });
    },
    transact() {
      return { status: 'unsupported' };
    },
    reset() {
      throw Error('上游实验须连同 CPU 重建实例');
    },
  };
  const kit = platform();
  kit.registry.registerDriver('espressif.sht31.v1_2_0', () => driver);
  // 注册和识别不能启动 CPU。仅在测试宿主明确发出 start 后装载固件。
  const createController = () => ({
    set() {
      throw Error('主控不接受环境量');
    },
    reset() {
      throw Error('请重建实验');
    },
    transact({ action, firmware }) {
      if (action !== 'start' || cpu) return { status: 'ignored' };
      cpu = new WasmEmulator('esp32c3');
      cpu.load_default_rom();
      cpu.load_firmware(firmware);
      return { status: 'matched' };
    },
  });
  kit.registry.registerDriver('espressif.esp32c3.v1_2_0', createController);
  const page = kit.page('Sim1');
  let pump,
    claim,
    ready = false,
    error,
    busError = false,
    replies = 0,
    reads = 0;
  worker.on('error', (e) => {
    error = e;
  });
  worker.on('message', (m) => {
    if (m.type === 'ready') ready = true;
    if (m.type === 'error') error = new Error(m.text);
  });
  const decode = (data) => pb.esp_cosim.v1.EmulatorMessage.decode(data);
  const port = {
    postMessage(buf, transfer) {
      const req = decode(unpackFrame(new Uint8Array(buf)).payload).busRequest;
      if (req) {
        assert.equal(req.i2c?.addr, addr);
        pending.add(String(req.correlationId));
      }
      port1.postMessage(buf, transfer);
    },
    set onmessage(fn) {
      port1.onmessage = (ev) => {
        try {
          const { register, busReply } = decode(new Uint8Array(ev.data));
          if (register) {
            const i = register.claims.find((c) => c.i2c)?.i2c;
            claim = { addr: i?.addr, SDA: i?.sdaPin, SCL: i?.sclPin };
            assert.deepEqual(claim, { addr, ...pins });
          }
          if (busReply) {
            assert.ok(pending.delete(String(busReply.correlationId)));
            assert.ok(busReply.ack);
            replies++;
            if (busReply.data.length) reads++;
          }
          fn(ev);
        } catch (e) {
          error = e;
        }
      };
    },
  };
  async function until(ok) {
    const end = Date.now() + 10000;
    while (!ok() && !error) {
      if (Date.now() >= end) throw Error('等待超时，无法判定');
      await delay(15);
    }
    if (error) throw error;
  }
  try {
    if (binding) {
      assert.equal(model.id, 'espressif.sht31@1.2.0');
      kit.register(binding.def);
      page.attach(binding.source, binding.placed);
    }
    if (controller) kit.register(controller.def);
    const host = controller ? page.attach(controller.source, controller.placed) : createController();
    assert.equal(cpu, undefined);
    assert.equal(host.transact({ action: 'start', firmware: file('_sensor_fw.bin') }).status, 'matched');
    pump = new CosimPump(cpu, { port, worker });
    const module = Uint8Array.from(binary).buffer;
    worker.postMessage({ type: 'start', port: port2, module, config: { pins, addr } }, [port2, module]);
    if (!(await pump.waitForDevice(5000))) throw error ?? Error('未挂载');
    pump.start(
      (out) => {
        if (out.includes('ESP_ERR_INVALID_RESPONSE')) busError = true;
        for (const hit of out.matchAll(/SENSOR: t=([\d.]+)/g)) temperatures.push(Number(hit[1]));
      },
      (e) => {
        error = e;
      },
    );
    await until(() => ready && claim);
    if (wrong) {
      await until(() => busError);
      await delay(250);
      assert.equal(replies + pending.size + temperatures.length, 0);
    } else {
      await until(() => temperatures.includes(22.5));
      for (const value of [30.5, 22.5]) {
        const index = temperatures.length,
          previous = reads;
        const target = binding ? page.select(binding.placed.primitiveId) : driver;
        target.set('temperature', value);
        await until(() => reads > previous && temperatures.slice(index).includes(value));
      }
      assert.ok(reads >= 3 && !busError);
    }
    if (error) throw error;
    console.log({
      claim,
      replies,
      reads,
      busError,
      temperatures: temperatures.filter((t, i) => t !== temperatures[i - 1]),
    });
  } finally {
    page.clear();
    pump?.stop();
    // Node 的 MessagePort 会维持进程活动，浏览器中没有这一步。
    pump?._yieldCh?.port1.close();
    pump?._yieldCh?.port2.close();
    port1.close();
    await worker.terminate();
    cpu?.free();
  }
}
