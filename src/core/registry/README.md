# 组件和注册环境

每个装配器调用一次 `createEnvironment()`。组件提供器件定义、目标和受信引擎，装配器选择组件、绑定主控实例并注入资源。不同环境可以安装同一芯片包，分别选用不同的后端。示例在仓库的 `src/` 目录用 Node.js 24 执行。

```sh
node --input-type=module <<'JS'
import { createEnvironment, installPassives } from './kernel/sdk.ts';
import { hardware } from './kernel/stm32f1/hal/index.ts';
const env = createEnvironment();
installPassives(env);
const chip = hardware();
env.installProcessor(chip);
console.log(env.definition('xinglight.green').pins);
console.log(env.describeEngine(chip.target.engine));
JS
```

- [公共类型](../contracts/index.ts)给出器件、主控目标、镜像和引擎包的契约。[引脚接口](../../kernel/port.ts)负责运行时电气交互。
- [装配](index.ts)使用独立的器件、目标与引擎表。`installProcessor` 注册主控包，`installBackend` 增加可选后端，`installProfile` 在已有后端上增加封装或虚拟接法。[基础器件](passives.ts)按需安装。宿主图元、窗口和原生库 ID 由入口管理。
- [资源读取](resources.ts)通过 `createAssetReader([{ id, sha256 }], read)` 接收宿主已批准的逻辑 ID 和文件摘要。宿主提供 `read(id)` 异步返回字节。任意路径、未知键、空数据或摘要不符均拒绝。镜像也可经此接口读取。主控包只能读取自己声明过的引擎资源。
- [目标](targets.ts)用 `env.targets.bind({ uid, profile }, name, bytes)` 将固件绑定到实例。启动时 `env.targets.start(device, image, asset, engineId)` 再次校验 UID、封装、芯片、容量、镜像和引擎兼容性。调用方负责在结束时释放返回的 CPU。
- [旧 SDK](../../kernel/sdk.ts)保留早期插件和对照实验共用的 `legacyEnvironment` 与原函数名。新入口应显式传递独立环境。

## 复核

```sh
node --test --test-isolation=none tests/registry/*.test.mjs
extension/node_modules/.bin/tsc -p tests/registry/tsconfig.json
```

测试在临时目录移除插件与传感器输入，仅装配基础器件及 F103，检查重复注册、镜像损坏、错误实例、资源越界与状态隔离。类型检查使用独立配置，可将第二条命令的可执行文件换成本机已安装的 TypeScript 编译器。
