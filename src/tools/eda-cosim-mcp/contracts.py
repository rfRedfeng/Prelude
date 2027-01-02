"""CoSim tool schemas, prompt templates and validation. No host or file access."""
import json
import re
from analysis_contract import ANALYSIS
from mcp_schema import BOOL, TEXT, ToolError, obj, require, validate


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


POWER = obj({**{key: {"type": "number"} for key in ("volts", "limitMa", "ohms", "riseUs", "rippleMv", "value")},
             "enabled": BOOL, "allowReverse": BOOL, "trip": BOOL, "precision": BOOL, "mode": {"type": "string", "enum": ["CC", "CR", "CP"]}}, [])
CHOICE = obj({"profile": TEXT, "pins": {"type": "object", "additionalProperties": {"type": "string"}},
              "power": POWER, "disabled": BOOL, "maxVolts": {"type": "number"}, "maxReverseMa": {"type": "number"}}, ["profile", "pins"])
POINT = {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2}
SHEET_OP = {
    "type": "object",
    "properties": {
        "op": {"type": "string", "enum": ["place", "remove", "wire", "unwire", "set_value"]},
        "model": TEXT,
        "ref": TEXT,
        "x": {"type": "number"},
        "y": {"type": "number"},
        "rotation": {"type": "number"},
        "value": {"type": "string"},
        "from": TEXT,
        "to": TEXT,
        "net": {"type": "string"},
        "wireId": TEXT,
        "waypoints": {"type": "array", "items": POINT},
    },
    "required": ["op"],
    "additionalProperties": False,
}
ACTION = {"actionId": TEXT}
RUN = {"runId": TEXT}
SESSION = {"session": TEXT}
FRAME = {**SESSION, "frame": TEXT}
DEVICE = {**FRAME, "ref": TEXT}


TOOLS = {
    "cosim_sessions": ("列出嘉立创专业版的窗口会话。", obj({})),
    "cosim_status": ("读取工程、原理图、页标识、协议版本、图纸版本与统一运行状态（state、runId、sampleSeq、hostClock）。仅此接口支持对旧版 v1 插件做只读兼容探测。", obj(SESSION)),
    "cosim_place_thermal": ("仅在指定工程的空白普通原理图放置 C3、SHT31、电阻、电源及 LED 和接线。会修改图纸，不导入固件或启动仿真。", obj({**FRAME, "project": TEXT, **ACTION}, ["session", "frame", "project"])),
    "cosim_bindings": ("查看模型、器件 UID、引脚、接线、图纸版本与电气连接摘要。", obj(FRAME)),
    "cosim_preflight": ("只读核对当前普通原理图的器件值、绑定和接线。不能代替客户端 ERC。", obj(FRAME)),
    "cosim_sheet_preview": ("只读预检普通原理图的放置、移除、接线、断线与改值操作，返回当前 sheetVersion、受影响位号、端点与预期网络变化。",
                            obj({**FRAME, "ops": {"type": "array", "items": SHEET_OP}}, ["session", "frame", "ops"])),
    "cosim_sheet_apply": ("在停机且图纸版本匹配时应用预检过的图纸修改，每步核对页面，写后从 EDA 回读校验，失败仅撤销本次改动。",
                          obj({**FRAME, "sheetVersion": TEXT, "ops": {"type": "array", "items": SHEET_OP}, **ACTION},
                              ["session", "frame", "sheetVersion", "ops"])),
    "cosim_open": ("按图中实际位号显式打开主控、传感器或已接入的逻辑分析仪窗口，不启动仿真。",
                   obj({**DEVICE, **ACTION}, ["session", "frame", "ref"])),
    "cosim_capture": ("在运行中的统一会话按位号控制已接线的逻辑分析仪。ms 为 1 至 5000 时开始采集，0 结束。",
                      obj({**DEVICE, "ms": {"type": "integer", "minimum": 0, "maximum": 5000}, **RUN, **ACTION},
                          ["session", "frame", "ref", "ms"])),
    "cosim_samples": ("统一运行仍活动且采集完成后分页读取相对地电压。每页最多 512 行，时间为绝对皮秒，未接线为 null。",
                      obj({**DEVICE, "startedAt": TEXT, "id": {"type": "integer", "minimum": 1},
                           "index": {"type": "integer", "minimum": 0, "maximum": 127}, **RUN},
                          ["session", "frame", "ref", "startedAt", "id", "index"])),
    "cosim_analysis": ("按 session、frame 和 runId 操作当前运行的可选分析。analysis.op 选 state 查看状态、"
                       "configure 选模块和网络、report 读摘要、export 返回报告文本、baseline 记住对照、"
                       "clear 清空、disable 关闭。修改须获授权，plant 更新当前实验，pid 仅适用于接入调参接口的主控固件，"
                       "sweep 只在暂停时逐档改输入并推进仿真，累计不超过 1 秒。",
                       obj({**FRAME, **RUN, "analysis": ANALYSIS, **ACTION}, [*FRAME, *RUN, "analysis"])),
    "cosim_apply": ("按器件 UID 提交全部绑定。可在停机的普通原理图切换主控，换芯或改脚后必须按新目标重新导入固件。",
                    obj({**FRAME, "bindings": {"type": "object", "additionalProperties": CHOICE},
                         "remember": {"type": "array", "items": TEXT}, **ACTION}, [*FRAME, "bindings"])),
    "cosim_firmware": ("只导入固件，不启动。多主控时指定 ref 位号或 uid。用 path 指定本机 .bin 或 STM32 的 Intel HEX (.hex) 文件（不超过 4 MiB），或用 example 选择内置示例 thermal、pwm、displays 或 buses。",
                       {**obj({**FRAME, "ref": TEXT, "uid": TEXT, "path": TEXT, "example": {"type": "string", "enum": ["thermal", "pwm", "displays", "buses"]}, **ACTION}, list(FRAME)),
                        "oneOf": [{"required": ["path"]}, {"required": ["example"]}]}),
    "cosim_start": ("在当前图页控制器上启动唯一运行并生成 runId。重复开始幂等返回当前运行。传 paused=true 时停在 0 µs 暂停态。",
                    obj({**FRAME, "paused": BOOL, **ACTION}, list(FRAME))),
    "cosim_pause": ("暂停指定原理图的统一运行，冻结 CPU、电路、传感器、外设与仪器。",
                    obj({**FRAME, **RUN, **ACTION}, list(FRAME))),
    "cosim_resume": ("从原时刻继续已暂停的统一运行。",
                     obj({**FRAME, **RUN, **ACTION}, list(FRAME))),
    "cosim_page_debug": ("在已暂停的统一运行中调试主控。inspect 可读 16 字节 SRAM，step 单步，runToPC 需地址（最多 1000 步）。",
                         obj({**FRAME, "uid": TEXT, "op": {"type": "string", "enum": ["inspect", "step", "runToPC"]},
                              "core": {"type": "integer", "minimum": 0, "maximum": 255},
                              "address": {"type": "integer", "minimum": 0, "maximum": 0xffffffff}, **RUN, **ACTION},
                             [*FRAME, "uid", "op"])),
    "cosim_advance": ("在已暂停的统一运行中推进 1 至 250000 整数微秒，结束后仍保持暂停。",
                      obj({**FRAME, "us": {"type": "integer", "minimum": 1, "maximum": 250000}, **RUN, **ACTION},
                          [*FRAME, "us"])),
    "cosim_input": ("在统一运行中按位号调整传感器温湿度、开关、电源或电子负载 closed（0/1），电源 volts / limitMa / ohms，负载 value、电阻 ohms 或电容 farads。",
                    obj({**FRAME, "ref": TEXT, "name": TEXT, "value": {"type": "number"}, **RUN, **ACTION},
                        [*FRAME, "ref", "name", "value"])),
    "cosim_result": ("只读当前统一运行的观测结果（runId、sampleSeq、state、clock=unified、control）。可用 memory 按 ref 读取最多 128 字节主 SRAM。",
                     obj({**FRAME, **RUN, "memory": obj({"ref": TEXT, "address": {"type": "integer", "minimum": 0x20000000, "maximum": 0x2002FFFF},
                                                         "bytes": {"type": "integer", "minimum": 1, "maximum": 128}})}, list(FRAME))),
    "cosim_stop": ("停止指定原理图的统一运行。传入 runId 时仅停止匹配的运行，不取消无关上传或关闭图页。",
                   obj({**FRAME, **RUN, **ACTION}, list(FRAME))),
    "cosim_cancel_upload": ("仅取消未完成的固件分块上传，不影响已绑定的固件或当前运行。",
                            obj({**FRAME, **ACTION}, list(FRAME))),
    "cosim_close_page": ("停机并解除当前图页的控制器绑定与会话资源。",
                         obj({**FRAME, **ACTION}, list(FRAME))),
}

THERMAL_PROMPT = {
    "name": "cosim_thermal_led",
    "description": "按图中实际器件位号逐步验收温控灯的开启、回差与关闭。",
    "arguments": [
        {"name": "sensor", "description": "SHT31 的图上位号", "required": False},
        {"name": "lamp", "description": "目标 LED 的图上位号", "required": False},
    ],
}


def thermal_prompt(arguments):
    require(isinstance(arguments, dict) and arguments.keys() <= {"sensor", "lamp"}, "只支持 sensor、lamp 两个位号")
    for ref in arguments.values():
        require(isinstance(ref, str) and re.fullmatch(r"[\w.-]{1,64}", ref), "请输入图上位号")
    text = f"""请在用户指定的普通原理图上验收内置温控灯固件。按真实位号核对传感器和 LED，位号参数为 {encode(arguments)}。
1. 用 cosim_sessions、cosim_status 核对窗口、工程、图页、protocolVersion=2 与 state=idle。未指定的位号按接线核对，目标不明确时先确认。普通原理图支持 capabilities.schematicRun 时，用状态中的 frame 直接联算。用户未要求改图时，保持原理图不变。
2. 用 cosim_bindings 核对当前普通原理图。按当前仿真目标核对示例的 SDA、SCL 和 LED 端口，ESP32-C3 依次为 IO5、IO6、IO7，ESP32-S3 依次为 IO8、IO9、IO38。SHT31 两线均上拉，ADDR 接地。LED 输出经限流电阻接阳极，阴极接地。草稿、缺失或冲突的绑定请报告并等待确认，不替用户猜脚号。
3. 若状态中 capabilities.preflight 为 true，先调用 cosim_preflight，按 issues 报告异常器件并在失败时停止。预检不代表客户端 ERC 通过。在同一 session、frame 用 cosim_firmware 加载 example=thermal，用 cosim_start（传 paused=true）启动统一运行并记录返回的 runId，再用 cosim_result 记录基线。仅当用户要求展示时才用 cosim_open 按图上位号打开窗口。
4. 依次设为 22.5、29、30、29、28 °C。每步携带 runId 调用 cosim_input 设置传感器 ref、name=temperature 和 value，再用 cosim_advance 推进 200000 微秒，用 cosim_result 读取并报告本步证据。依次应灭、灭、亮、亮、灭。两次 29 °C 要分别验证，期间不重启。
5. 逐步对照实际 us 增量、sampleSeq、sensor 新增读取、log 或 uart 新增的 THERMO 温度和控制指令、对应 LED 输出端口的电平与电压、目标 LED 的 lit 与 ma。缺证据标记未验证，观测不符报告首个失败步骤，不复用旧日志。无论成功或中断，均携带本次 runId 调用 cosim_stop 停止并报告结果。不要将结果表述为原生按钮、动画或实物验证。"""
    return {"description": THERMAL_PROMPT["description"], "messages": [
        {"role": "user", "content": {"type": "text", "text": text}},
    ]}


def catalog():
    return {"tools": [{"name": name, "description": desc, "inputSchema": schema}
                      for name, (desc, schema) in TOOLS.items()]}
