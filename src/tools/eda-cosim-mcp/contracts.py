"""CoSim tool schemas, prompt templates and validation. No host or file access."""
import json
import math
import re
import sys


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


class ToolError(Exception):
    """A message safe to return to the caller."""


def require(ok, message="工具参数无效"):
    if not ok:
        raise ToolError(message)


def obj(properties, required=None):
    return {"type": "object", "properties": properties, "additionalProperties": False,
            "required": list(properties) if required is None else required}


TEXT = {"type": "string", "minLength": 1}
BOOL = {"type": "boolean"}
CHOICE = obj({"profile": TEXT, "pins": {"type": "object", "additionalProperties": {"type": "string"}}})
SESSION = {"session": TEXT}
FRAME = {**SESSION, "frame": TEXT}
DEVICE = {**FRAME, "ref": TEXT}
TOOLS = {
    "cosim_sessions": ("列出嘉立创专业版的窗口会话。", obj({})),
    "cosim_status": ("读取工程、原图和图框。running 表示独立验收，hostActive 表示图页会话，hostClock.control 区分 prelude 和 eda。连续读取 hostClock.us 确认是否推进。", obj(SESSION)),
    "cosim_place_thermal": ("仅在指定工程的空白 SimulIDE 页放置 C3、SHT31、电阻、电源及 LED 和接线。会修改图纸，不导入固件或启动仿真。", obj({**FRAME, "project": TEXT})),
    "cosim_convert": ("把当前原理图转换至已打开的空白或配对仿真页。manual 为 true 时手动绑定。",
                      obj({**SESSION, "project": TEXT, "source": TEXT, "manual": BOOL}, ["session", "project", "source"])),
    "cosim_bindings": ("查看模型、器件 UID、引脚与接线。主控的 target 是目标芯片，engine 是执行引擎，variants 保存了各目标的原有配脚。", obj(FRAME)),
    "cosim_preflight": ("只读核对配对页或示例页的器件值、绑定和接线。不能代替客户端 ERC。", obj(FRAME)),
    "cosim_open": ("按图中实际位号显式打开主控、传感器或已接入的逻辑分析仪窗口，不启动仿真。",
                   obj(DEVICE)),
    "cosim_capture": ("在运行中的验收会话按位号控制已接线的逻辑分析仪。ms 为 1 至 5000 时开始采集，0 结束。",
                      obj({**DEVICE, "ms": {"type": "integer", "minimum": 0, "maximum": 5000}})),
    "cosim_samples": ("验收仍运行且采集完成后分页读取相对地电压。使用 result.analyzer 的 startedAt 和 segment.id。"
                      "每页最多 512 行，时间为绝对皮秒，D0 至 D3 未接线时为 null。",
                      obj({**DEVICE, "startedAt": TEXT, "id": {"type": "integer", "minimum": 1},
                           "index": {"type": "integer", "minimum": 0, "maximum": 127}})),
    "cosim_apply": ("按器件 UID 提交全部绑定。pins 由模型脚号映射至原脚号，remember 指定保存模板的 UID。可在停机的配对页切换主控，换芯或改脚后必须按新目标重新导入固件。",
                    obj({**FRAME, "bindings": {"type": "object", "additionalProperties": CHOICE},
                         "remember": {"type": "array", "items": TEXT}}, [*FRAME, "bindings"])),
    "cosim_firmware": ("只导入固件，不启动。多主控时指定 ref 位号或 uid，来源为 cosim_status.controllers。"
                       "用 path 指定本机 .bin 或 STM32 的 Intel HEX (.hex) 文件，原文件不超过 4 MiB。"
                       "也可用 example 选择内置示例 thermal、pwm、displays 或 buses。path 和 example 二选一。",
                       {**obj({**FRAME, "ref": TEXT, "uid": TEXT, "path": TEXT, "example": {"type": "string", "enum": ["thermal", "pwm", "displays", "buses"]}}, list(FRAME)),
                        "oneOf": [{"required": ["path"]}, {"required": ["example"]}]}),
    "cosim_start": ("启动由 advance 手动推进的验收会话。", obj(FRAME)),
    "cosim_page_debug": ("在 cosim_start 独立会话调试主控。inspect 可按地址读 16 字节 SRAM，step 单步，runToPC 需地址，最多 1000 步。默认核 0。",
                         obj({**FRAME, "uid": TEXT, "op": {"type": "string", "enum": ["inspect", "step", "runToPC"]},
                              "core": {"type": "integer", "minimum": 0, "maximum": 255},
                              "address": {"type": "integer", "minimum": 0, "maximum": 0xffffffff}},
                             [*FRAME, "uid", "op"])),
    "cosim_advance": ("推进指定的仿真微秒数。", obj({**FRAME, "us": {"type": "integer", "minimum": 1, "maximum": 250000}})),
    "cosim_input": ("按位号调整传感器温湿度，图页会话等固件下一次采样后再读。独立验收还支持开关 closed 为 0 或 1、非零电阻 ohms 为 1 至 1e8，需推进后再读。",
                    obj({**FRAME, "ref": TEXT, "name": TEXT, "value": {"type": "number"}})),
    "cosim_result": ("只读当前图框的实测结果。clock=native 表示图页联算，control=prelude 由主控或菜单启停，control=eda 跟随宿主启停，clock=independent 为独立验收，后者未运行客户端 ERC。支持 SRAM 读回的主控可用 memory 按 ref 指定，最多 128 字节。",
                     obj({**FRAME, "memory": obj({"ref": TEXT, "address": {"type": "integer", "minimum": 0x20000000, "maximum": 0x2002FFFF},
                                                  "bytes": {"type": "integer", "minimum": 1, "maximum": 128}})}, list(FRAME))),
    "cosim_stop": ("停止指定仿真图的验收会话并取消未完成的固件传输。图页会话仍由当前控制方停止。", obj(FRAME)),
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
    text = f"""请在用户指定的独立仿真图上验收内置温控灯固件。按真实位号核对传感器和 LED，位号参数为 {encode(arguments)}。
1. 用 cosim_sessions、cosim_status 核对窗口、工程与图页。未指定的位号按接线核对，目标不明确时先确认。若用户授权从当前原图转换，用 cosim_convert 转到已打开的空白或配对页，再读状态核对图框。不要改源图。
2. 用 cosim_bindings 核对配对图或已搭建的示例图。示例图不执行转换或改绑。按当前仿真目标核对示例的 SDA、SCL 和 LED 端口，ESP32-C3 依次为 IO5、IO6、IO7，ESP32-S3 依次为 IO8、IO9、IO38。SHT31 两线均上拉，ADDR 接地。LED 输出经限流电阻接阳极，阴极接地。草稿、缺失或冲突的绑定请报告并等待确认，不替用户猜脚号。已有仿真运行时停止本次操作。
3. 若状态中 capabilities.preflight 为 true，先调用 cosim_preflight，按 issues 报告异常器件并在失败时停止。预检不代表客户端 ERC 通过。在同一 session、frame 用 cosim_firmware 加载 example=thermal，用 cosim_start 启动一次，用 cosim_result 记录基线。只用独立验收时钟，不点顶部按钮。仅当用户要求展示时才用 cosim_open 按图上位号打开窗口。
4. 依次设为 22.5、29、30、29、28 °C。每步调用 cosim_input 设置传感器 ref、name=temperature 和 value，再用 cosim_advance 推进 200000 微秒，用 cosim_result 读取并报告本步证据。依次应灭、灭、亮、亮、灭。两次 29 °C 要分别验证，期间不重启。
5. 逐步对照实际 us 增量、sensor 新增读取、log 或 uart 新增的 THERMO 温度和控制指令、对应 LED 输出端口的电平与电压、目标 LED 的 lit 与 ma。缺证据标记未验证，观测不符报告首个失败步骤，不复用旧日志。无论成功或中断，均用 cosim_stop 停止本次已启动的验收并报告是否成功。不要将结果表述为原生按钮、动画或实物验证。"""
    return {"description": THERMAL_PROMPT["description"], "messages": [
        {"role": "user", "content": {"type": "text", "text": text}},
    ]}


def validate(value, schema):
    kind = schema["type"]
    if kind == "object":
        require(isinstance(value, dict))
        require(set(schema.get("required", [])) <= value.keys(), "缺少必填参数")
        for key, item in value.items():
            require(isinstance(key, str) and key and key not in ("__proto__", "prototype", "constructor"))
            child = schema.get("properties", {}).get(key, schema["additionalProperties"])
            require(child, "存在未定义的参数")
            validate(item, child)
        if "oneOf" in schema:
            require(sum(set(option["required"]) <= value.keys() for option in schema["oneOf"]) == 1,
                    "请指定 path 或 example，仅限一项")
    elif kind == "array":
        require(isinstance(value, list))
        for item in value:
            validate(item, schema["items"])
    elif kind == "string":
        require(isinstance(value, str) and len(value.strip()) >= schema.get("minLength", 0)
                and "\0" not in value and ("enum" not in schema or value in schema["enum"]))
    elif kind == "boolean":
        require(type(value) is bool)
    elif kind == "integer":
        require(type(value) is int and value >= schema["minimum"] and ("maximum" not in schema or value <= schema["maximum"]))
    elif kind == "number":
        require(type(value) in (float, int) and -sys.float_info.max <= value <= sys.float_info.max and math.isfinite(value))
    else:
        raise ToolError("不支持的参数类型")


def catalog():
    return {"tools": [{"name": name, "description": desc, "inputSchema": schema}
                      for name, (desc, schema) in TOOLS.items()]}
