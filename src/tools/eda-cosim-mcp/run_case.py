"""Run the thermal LED acceptance case using only the public CoSim MCP tools."""
import argparse
import asyncio
import json
import math
from pathlib import Path
import re
import sys

from server import Client, ToolError

DEFAULT_CASE = Path(__file__).resolve().parents[2] / "examples/acceptance/thermal-led.json"
# The thermal example's serial contract. Never copy arbitrary UART text to a report.
THERMO = re.compile(r"\bTHERMO: T=(-?\d{1,3}\.\d{2}) C GPIO(\d{1,2})=([01]) LED=(ON|OFF)\b")


class CaseError(Exception):
    """Only fixed, non-identifying diagnostics may reach the report."""


class Arguments(argparse.ArgumentParser):
    def error(self, message):
        # argparse's default errors can echo session IDs and paths.
        raise CaseError("需要 --session、--project，以及 --source 或 --frame 二选一，详见 --help")


def require(ok, message):
    if not ok:
        raise CaseError(message)


def options(argv):
    parser = Arguments(description="按 JSON 用例验证温控固件、GPIO 电压与 LED 支路。", allow_abbrev=False)
    parser.add_argument("--session", required=True, help="目标专业版会话")
    parser.add_argument("--project", required=True, help="目标工程标识")
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--source", help="转换当前相同的原理图到已打开的空白或配对页")
    target.add_argument("--frame", help="只使用当前配对页或已搭好的课堂页图框")
    parser.add_argument("--case", type=Path, default=DEFAULT_CASE, help="温控用例 JSON，默认 thermal-led.json")
    parser.add_argument("--firmware", help="用本机 .bin 或 STM32 的 Intel HEX (.hex) 替换内置示例，仍按本用例的 THERMO 串口格式验收")
    args = parser.parse_args(argv)
    require(all(s.strip() for s in (args.session, args.project, args.source or args.frame or "")), "会话、工程和图页不能为空")
    return args


def number(x):
    return type(x) in (float, int) and math.isfinite(x)


def load_case(path):
    case = json.loads(path.read_text(encoding="utf-8-sig"))
    require(isinstance(case, dict) and case.get("firmware") == {"example": "thermal"},
            "需要温控灯用例，本地固件只能由 --firmware 指定")
    for field in ("sensor", "lamp"):
        require(isinstance(case.get(field), str) and case[field].strip(), "用例缺少传感器或灯位号")
    require(type(case.get("io")) is int and 0 <= case["io"] <= 21, "GPIO 编号无效")
    require(isinstance(case.get("steps"), list) and case["steps"], "用例需要至少一个步骤")
    for step in case["steps"]:
        require(isinstance(step, dict) and number(step.get("temperature")) and -40 <= step["temperature"] <= 125
                and type(step.get("us")) is int and 1 <= step["us"] <= 250000 and type(step.get("lit")) is bool,
                "检查温度、推进时间和预期灯状态")
    return case


def check_page(status, project, page, key, identity):
    require(status.get("project") == project, "当前工程不匹配")
    require(status.get(key) == identity, "当前源图或仿真图框不匹配")
    require(status.get("page") != "draft", "草稿需要先确认模型与引脚绑定")
    require(status.get("page") == page, "当前页类型不符合要求")
    require(status.get("running") is False and status.get("hostActive") is False, "已有仿真运行或未确认空闲状态")


def find_one(items, key, value):
    hits = [item for item in items if isinstance(item, dict) and item.get(key) == value]
    require(len(hits) == 1, "目标器件、引脚或观测缺失或不唯一")
    return hits[0]


def check_bindings(data, case):
    for ref, category in [(case["sensor"], "sensor"), (case["lamp"], "led")]:
        row = find_one(data["rows"], "ref", ref)
        profile = (row.get("choice") or {}).get("profile")
        require(profile and row.get("origin") != "unbound", "请先确认目标器件绑定")
        model = find_one(data["models"], "id", profile)
        require(model.get("category") == category, "目标位号与用例模型不符")


def new_tail(before, after):
    """The plugin retains only the latest 40 lines and 4096 UART characters."""
    for size in range(min(len(before), len(after)), 0, -1):
        if before[-size:] == after[:size]:
            return after[size:]
    return after


def serial(before, after):
    # Prefer complete ESP_LOG lines. Ordinary UART text can include boot messages
    # or a partial last line. Never treat an earlier matching sample as new.
    lines = new_tail(before.get("log", []), after.get("log", []))
    uart = new_tail(before.get("uart", ""), after.get("uart", ""))
    matches = THERMO.findall("\n".join(lines)) or THERMO.findall(uart)
    if not matches:
        return None
    temp, io, high, led = matches[-1]
    return {"temperature": float(temp), "io": int(io), "high": high == "1", "lit": led == "ON"}


def sample(data, case):
    require(data.get("mode") == "acceptance" and data.get("clock") == "independent", "未使用独立验收时钟")
    sensor = data.get("sensor")
    require(isinstance(sensor, dict) and sensor.get("ref") == case["sensor"], "未找到目标传感器")
    require(type(sensor.get("reads")) is int and number(data.get("us")), "缺少读取次数或仿真时间")
    return sensor


def evaluate(case, step, before, after):
    sensor = sample(after, case)
    value = find_one(sensor["inputs"], "name", "temperature").get("value")
    pin = find_one(after["pins"], "io", case["io"])
    lamp = find_one(after["leds"], "ref", case["lamp"])
    actual = serial(before, after)
    lit = step["lit"]
    high, volts = pin.get("high"), pin.get("volts")
    on, ma = lamp.get("lit"), lamp.get("ma")
    reads = sensor["reads"] - before["sensor"]["reads"]
    require(number(value) and number(after.get("advancedUs")), "缺少实际温度或推进量")
    require(type(high) is bool and number(volts) and type(on) is bool and number(ma), "缺少有效电平、电压或 LED 电流")
    checks = {
        "clock": after["us"] - before["us"] == after["advancedUs"] == step["us"],
        "temperature": value == step["temperature"],
        "newReads": reads > 0,
        "serial": actual == {"temperature": round(step["temperature"], 2), "io": case["io"], "high": lit, "lit": lit},
        "gpio": high is lit,
        "output": pin.get("connected") is True and pin.get("mode") == "输出",
        # Match the 3.3 V network's stable levels and visibleMA in circuit.ts.
        "voltage": volts >= 0.75 * 3.3 if lit else volts <= 0.25 * 3.3,
        "lamp": on is lit,
        "current": ma >= 0.05 if lit else 0 <= ma < 0.05,
    }
    return {
        "temperature": step["temperature"], "expectedLit": lit, "fromUs": before["us"], "us": after["us"],
        "advancedUs": after["advancedUs"], "sensorC": value, "newReads": reads, "serial": actual,
        "gpio": {"io": case["io"], "high": high, "volts": volts}, "led": {"lit": on, "ma": ma},
        "warningCount": len(after.get("warnings", [])), "failed": [name for name, ok in checks.items() if not ok],
    }


async def execute(client, args, case, report):
    async def call(method, **params):
        report["stage"] = method
        return await client.call("cosim_" + method, {"session": args.session, **params})

    status = await call("status")
    if args.source:
        check_page(status, args.project, "schematic", "source", args.source)
        converted = await call("convert", project=args.project, source=args.source)
        status = await call("status")
        frame = converted.get("frame")
        require(isinstance(frame, str) and frame, "未确认转换目标图框")
        for page in (converted, status):
            check_page(page, args.project, "paired", "frame", frame)
            require(page.get("source") == args.source, "转换后的配对源图不一致")
    else:
        frame = args.frame
        check_page(status, args.project, "lab" if status.get("page") == "lab" else "paired", "frame", frame)
    check_bindings(await call("bindings", frame=frame), case)
    if status.get("capabilities", {}).get("preflight") is True:
        check = await call("preflight", frame=frame)
        require(check.get("frame") == frame and check.get("nativeErc") == "not-run",
                "图页预检回执与请求不匹配")
        if check.get("ok") is not True or check.get("issues") != []:
            report["preflight"] = "blocked"
            raise CaseError("图页预检失败，请用 cosim_preflight 核对异常器件与接线")
        report["preflight"] = "passed"
    image = {"path": args.firmware} if args.firmware is not None else case["firmware"]
    await call("firmware", frame=frame, **image)
    report["stopped"] = None
    await call("start", frame=frame)
    try:
        before = await call("result", frame=frame)
        sample(before, case)
        require(before["us"] == 0, "验收没有从初始时刻开始")
        for i, step in enumerate(case["steps"], 1):
            report["step"] = i
            await call("input", frame=frame, ref=case["sensor"], name="temperature", value=step["temperature"])
            await call("advance", frame=frame, us=step["us"])
            after = await call("result", frame=frame)
            row = evaluate(case, step, before, after)
            report["steps"].append(row)
            if row["failed"]:
                missing_serial = row["serial"] is None and row["failed"] == ["serial"]
                report["outcome"] = "unverified" if missing_serial else "failed"
                report["error"] = "观察结果与预期不符" if row["serial"] else "本步没有新的 THERMO 输出"
                return
            before = after
        report["outcome"] = "passed"
    finally:
        # A stop error must not erase a failed step or produce a false pass.
        try:
            result = await client.call("cosim_stop", {"session": args.session, "frame": frame})
            report["stopped"] = result.get("stopped") is True
        except (ToolError, OSError, ValueError, AttributeError):
            report["stopped"] = False
        if not report["stopped"]:
            report["stopError"] = "未确认停机，请检查当前验收会话"


async def main(argv):
    report = {"outcome": "unverified", "stage": "case", "steps": [],
              "clock": "independent", "preflight": "unavailable", "nativeErc": "not-run", "nativePlayback": "not-run"}
    try:
        args = options(argv)
        case = load_case(args.case)
        report["planned"] = len(case["steps"])
        async with Client() as client:
            await execute(client, args, case, report)
    except CaseError as exc:
        report["error"] = str(exc)
    except ToolError:
        report["error"] = "工具调用失败，未自动重发。请检查目标页、绑定和当前仿真状态"
    except (KeyError, TypeError, ValueError, OSError, AttributeError, OverflowError):
        report["error"] = "请检查用例文件或工具返回的观测字段"
    report["ok"] = report["outcome"] == "passed" and report.get("stopped") is True and "error" not in report
    if report["ok"]:
        report["stage"] = "complete"
    elif report["outcome"] == "passed":
        report.update(stage="stop", outcome="unverified")
    return report


if __name__ == "__main__":
    try:
        result = asyncio.run(main(sys.argv[1:]))
        sys.stdout.buffer.write((json.dumps(result, ensure_ascii=False, allow_nan=False) + "\n").encode("utf-8"))
        sys.exit(0 if result["ok"] else 1)
    except (KeyboardInterrupt, BrokenPipeError):
        sys.exit(1)
