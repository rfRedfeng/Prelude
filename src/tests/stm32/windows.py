"""Five independent clock steps on an explicitly selected, pre-bound Windows fixture."""
import argparse
import asyncio
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools/eda-cosim-mcp"))
import server


PROFILE = "st.stm32f103c8.virtual.v1"
STEPS = [(22.5, 10, False), (29, 11, False), (30, 10, True), (29, 11, True), (28, 10, False)]


def check(condition, message):
    if not condition:
        raise ValueError(message)


def one(rows, **fields):
    matches = [row for row in rows if all(row.get(k) == v for k, v in fields.items())]
    check(len(matches) == 1, f"未找到唯一匹配项 {fields}")
    return matches[0]


def verify(r, index, previous):
    temp, delta, lit = STEPS[index]
    check(r["clock"] == "independent" and r["nativeErc"] == "not-run", "时钟来源发生变化")
    check(r["advancedUs"] == 200000 and r["us"] == (index + 1) * 200000, "推进时间有误")
    mcu = one(r["controllers"], ref="U1", profile=PROFILE, file="温控灯示例")
    sensor = one(r["sensors"], ref="U2", address=0x44)
    check(one(sensor["inputs"], name="temperature")["value"] == temp, "温度未生效")
    check(sensor["reads"] - previous == delta, f"{r['us']} µs 有效读取增量不符")
    pin = one(mcu["pins"], io=5, quality="valid", connected=True)
    lamp = one(r["leds"], ref="LED1")
    check(pin["high"] is lit and lamp["lit"] is lit, f"{r['us']} µs 灯态或 PA5 不符")
    voltage, current = pin["volts"], lamp["ma"]
    if lit:
        check(3.18 < voltage < 3.21 and 3.50 < current < 3.53, "带载电压或电流不符")
    else:
        check(abs(voltage) < 0.02 and abs(current) < 0.001, "关灯后仍有输出")
    print(f"{r['us']:7} µs  {temp:4} °C  +{delta}  PA5 {voltage:.3f} V  LED1 {current:.3f} mA")
    return sensor["reads"]


async def run(c, session, project, frame):
    async def call(method, **params):
        return await c.call("cosim_" + method, dict(session=session, frame=frame, **params))

    async def idle():
        s = await c.call("cosim_status", {"session": session})
        check((s.get("project"), s.get("frame"), s.get("page")) == (project, frame, "paired"),
              "工程或图页不匹配")
        check(s["ready"] and not s["running"] and not s["hostActive"] and not s.get("upload"),
              "请先确认图页就绪、无传输且已停机")
        check(len(s["controllers"]) == 1, "实验只允许一个主控")
        one(s["controllers"], ref="U1", target="stm32f103c8", profile=PROFILE, file="温控灯示例")

    await idle()
    preflight = await call("preflight")
    check(preflight["ok"] and not preflight["issues"], "图页预检未通过")
    await idle()
    start = await call("start")
    try:
        previous = one(start["sensors"], ref="U2", address=0x44)["reads"]
        check(start["clock"] == "independent" and start["us"] == previous == 0, "起点不符")
        for index, (value, _, _) in enumerate(STEPS):
            await call("input", ref="U2", name="temperature", value=value)
            previous = verify(await call("advance", us=200000), index, previous)
    finally:
        await call("stop")
    await idle()
    print("五步通过，已停机。本次未执行原生 ERC。")


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("session", "project", "frame"):
        parser.add_argument("--" + key, required=True)
    async with server.Client() as c:
        await run(c, **vars(parser.parse_args()))


if __name__ == "__main__":
    asyncio.run(main())
