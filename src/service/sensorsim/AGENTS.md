# AGENTS.md · AI 使用契约

> 给任何要操作本工程的 AI（Claude Code / Codex / Hermes / 其他）看的。
> 规则不是建议，是契约。违反契约的输出视为无效。

## 一、你能做什么

| 任务 | 入口 | 产物 |
|---|---|---|
| 生成板描述 | 写 `board.json`，符合 `schemas/board.schema.json` | 一个 JSON 文件 |
| 预检接线 | `bash bin/sensorsim check --board <file>` | 退出码 + JSON |
| 跑一次仿真 | `bash bin/sensorsim run --board <file> --firmware <bin> --chip <chip>` | `out/<name>/events.jsonl` |
| 出判定报告 | `bash bin/sensorsim report out/<name>` | `out/<name>/report.json` + `.md` |

## 二、你不能做什么

1. **不许改 `emu/` 下的版本**。要试新版，装到 `emu/v<版本>/` 并在报告里写明换了版本、为什么。
2. **不许改 `schemas/` 来让一次失败的校验通过**。schema 变了必须单独提交，并说明为什么。
3. **不许把「没跑到」写成「通过」**。跑不起来、模型没加载、仿真超时，报告里必须是 `unknown` 或 `fail`，不是 `pass`。
4. **不许对 `report.json` 二次加工后当作原始结果**。要加工就另存文件，原文保留。
5. **不许声称验证了位级时序**。见 PROJECT.md「已知边界」。

## 三、生成 board.json 的规矩

最小可用：

```json
{
  "parts": {
    "sht31": { "module": "sht31.wasm", "pins": { "SCL": 6, "SDA": 5 } }
  },
  "devices": {},
  "wires": []
}
```

- `pins` 的值是**芯片 GPIO 编号**，不是引脚序号
- 键（`SCL` / `SDA` / `CS` / `DIN`）是**器件自己声明的引脚名，大小写敏感**；写错不会报错，只会"静默不接线"
- 没有官方模型的芯片，用 `devices` 里的 `regfile` 兜底：

```json
{ "devices": { "expander": { "type": "regfile", "i2c": 1, "addr": "0x20", "width": 8 } } }
```

- 生成后必须跑 `check`，并在运行时核对器件实际挂载、引脚映射和总线声明。只通过 I²C 总线应答的器件可能显示 `drives no pin`，接线诊断以总线声明、接线警告及事务为依据。

## 四、怎么读报告

`report.json` 的结构固定：

```json
{
  "meta":     { "board": "...", "firmware": "...", "chip": "...", "emu": "1.2.0", "duration_s": 20 },
  "totals":   { "events": 0, "by_kind": {} },
  "checks":   [ { "id": "i2c.ack", "level": "pass|warn|fail|unknown", "detail": "..." } ],
  "verdict":  "pass|fail|unknown"
}
```

判定顺序：任何一条 `fail` → `verdict=fail`；全是 `pass`/`warn` → `pass`；出现 `unknown` 且无 `fail` → `unknown`。

**跟人汇报时必须原样引用 `checks[].detail`**，不要自己归纳成"基本正常"。

## 五、加一个新器件的流程

1. 先查 emu 示例包有没有现成模型（`examples/` 与官方 parts）
2. 没有 → 先写 `regfile` 让固件能过初始化，跑通链路
3. 还不够（需要真实应答行为）→ 再写 wasm 模型
4. 模型加进 board.json 前，跑自检：写入值 → 读回 → 比对
5. 自检不过，报告里必须显式写「模型未通过自检」，不许让它参与判定

## 六、失败怎么说

```
"仿真没跑起来"        → 贴启动日志最后 10 行 + 退出码
"模型没加载"          → 贴 `part ... attached` 那几行
"从机无应答"          → 贴对应的 BusRequest 及其后 10ms 内有没有 BusReply
"我不确定"           → 就说"我不确定"，别猜
```

## 七、提交规矩

- 一次改动一件事，提交信息写清「改了什么 + 为什么」
- `out/`、`emu/`、固件二进制和从上游获取的示例模型不进公开仓库
- 提交内容、公开文档和 Issue 示例只使用场景说明或合成数据。实际测试日志、报告、个人路径和邮箱保存在本地
- 报告相关的规则改动，必须同步更新 `docs/判定规则.md`
