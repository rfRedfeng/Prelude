"""Analysis operations share the current editor run, never a second simulation."""
import re

from mcp_schema import BOOL, TEXT, Choice, obj, require


def enum(*choices):
    return {"type": "string", "enum": list(choices)}


def number(low, high):
    return {"type": "number", "minimum": low, "maximum": high}


POSITIVE = {"type": "number", "exclusiveMinimum": 0}
NUMBER = {"type": "number"}
UNIT_PATTERN = r"^[A-Za-z0-9一-鿿°%µμΩ℃][A-Za-z0-9一-鿿°%µμΩ℃·²³^/-]{0,15}$"
TARGET_RANGES = {"firstOrder": (-1e6, 1e6), "thermal": (-100, 300), "motor": (0, 100000), "led": (0, 1000)}
FIXED_UNITS = {"thermal": "°C", "motor": "rpm", "led": "mA"}
PLANT = obj({
    "kind": enum(*TARGET_RANGES),
    "mode": enum("firmware", "hysteresis", "pi", "pid"),
    "target": number(*TARGET_RANGES["firstOrder"]), "band": number(0.000001, 10000),
    "unit": {**TEXT, "maxLength": 16, "pattern": UNIT_PATTERN},
    "gain": number(-1e6, 1e6), "offset": number(-1e6, 1e6), "tauS": number(1e-6, 1e6),
    **{key: number(0, 1000) for key in ("kp", "ki", "kd")},
    "supplyV": number(0.1, 48), "ambientC": number(-100, 200), "heaterW": number(0, 10000),
    "lossWPerC": number(0.001, 1000), "capacityJPerC": number(0.001, 100000),
    "loadNm": number(0, 10), "stall": BOOL, "resistanceOhm": number(0.1, 1000000), "forwardV": number(0, 48),
}, ["kind"])
MODULES = ["static", "transient", "pwm", "bus", "pid", "plant"]
# Keep the alternatives disjoint. A read must not silently carry a write.
ANALYSIS_OPS = [
    obj({"op": enum("state", "report", "baseline", "clear", "disable")}),
    obj({"op": enum("export"), "format": enum("json", "html", "csv")}),
    obj({"op": enum("configure"),
         "modules": {"type": "array", "minItems": 1, "maxItems": len(MODULES),
                     "uniqueItems": True, "items": enum(*MODULES)},
         "net": TEXT, "negative": TEXT, "ref": TEXT, "drive": TEXT, "mcu": TEXT, "sensor": TEXT,
         "target": NUMBER, "band": POSITIVE, "limitMa": POSITIVE, "intervalUs": number(0.01, 1000000),
         "protocol": enum("spi", "uart", "i2c"), "cs": TEXT, "threshold": NUMBER, "timeoutUs": POSITIVE,
         "baud": {"type": "integer", "minimum": 50, "maximum": 10000000},
         "mode": {"type": "integer", "minimum": 0, "maximum": 3}, "plant": PLANT},
        ["op", "modules", "net"]),
    obj({"op": enum("pid"), "ref": TEXT, "kp": number(0, 2), "ki": number(0, 0.125),
         "kd": number(0, 8), "target": number(0.1, 3.3)}),
    obj({"op": enum("plant"), "plant": {**PLANT, "required": [], "minProperties": 1}}),
    obj({"op": enum("sweep"), "ref": TEXT, "name": enum("value", "volts", "ohms", "farads", "closed"),
         "values": {"type": "array", "items": NUMBER, "minItems": 1, "maxItems": 32},
         "dwellUs": {"type": "integer", "minimum": 1, "maximum": 250000}}),
]


def check_analysis(value):
    op = value["op"]
    if "plant" in value:
        plant = value["plant"]
        kind = plant.get("kind")
        if "unit" in plant:
            require(re.fullmatch(UNIT_PATTERN, plant["unit"]), "请使用 1～16 个无空白的单位字符，如 kPa 或 m/s²")
            if kind in FIXED_UNITS:
                require(plant["unit"] == FIXED_UNITS[kind], "该模型的单位固定为 " + FIXED_UNITS[kind])
        if kind and "target" in plant:
            lo, hi = TARGET_RANGES[kind]
            require(lo <= plant["target"] <= hi, "目标值超出该模型范围")
    if op == "configure":
        require(("plant" in value["modules"]) == ("plant" in value), "plant 模块和参数须一起指定")
        if "sensor" in value:
            require(value.get("plant", {}).get("kind") == "thermal", "仅温控实验可绑定传感器")
        if "limitMa" in value:
            require("ref" in value, "电流告警需要监测位号 ref")
        if "bus" in value["modules"]:
            require(value.get("protocol"), "总线分析需指定协议")
            require(value["protocol"] == "uart" or "drive" in value, "I²C、SPI 需要时钟网络 drive")
            require(value["protocol"] == "spi" or "cs" not in value, "仅 SPI 使用片选网络")
    elif op == "sweep":
        require(len(value["values"]) * value["dwellUs"] <= 1000000, "扫描累计时间超过 1 秒")
        if value["name"] == "closed":
            require(all(v in (0, 1) for v in value["values"]), "开关仅接受 0 或 1")
        if value["name"] == "farads":
            require(all(1e-12 <= v <= 0.01 for v in value["values"]), "电容值应在 1 pF 至 10 mF 之间")
        if value["name"] == "ohms":
            require(all(1 <= v <= 1e8 for v in value["values"]), "电阻值应在 1 Ω 至 100 MΩ 之间")


ANALYSIS = Choice("op", ANALYSIS_OPS, check_analysis)
