"""Run ordered virtual-part inputs and observe subsequent firmware output."""
import json
from pathlib import Path
import re
import socket
import subprocess
import time


def read_steps(path, board):
    steps = json.loads(Path(path).read_text(encoding="utf-8"))
    parts = json.loads(Path(board).read_text(encoding="utf-8"))["parts"]
    if not isinstance(steps, list) or not steps:
        raise ValueError("场景应为非空步骤数组")
    for step in steps:
        if not isinstance(step, dict) or set(step) != {"part", "input", "expect"}:
            raise ValueError("每步需要 part、input、expect")
        if not all(isinstance(v, str) and v.strip() for v in step.values()):
            raise ValueError("场景字段应为非空文本")
        if step["part"] not in parts or not re.fullmatch(r"[\w.-]+", step["part"]):
            raise ValueError("场景器件与板描述不匹配")
        if not re.fullmatch(r"[\w.:=+-]+", step["input"]):
            raise ValueError("输入应为单个器件指令参数")
    return steps


def remaining(deadline):
    seconds = deadline - time.monotonic()
    if seconds <= 0:
        raise TimeoutError("场景等待超时")
    return seconds


def drive(address, steps, log, deadline, process, completed):
    while process.poll() is None:
        try:
            channel = socket.create_connection(address, timeout=remaining(deadline))
            break
        except ConnectionRefusedError:
            time.sleep(0.05)
    else:
        raise RuntimeError("模拟器在控制接口就绪前退出")
    with channel, channel.makefile("rb") as replies, open(log, "rb") as output:
        for step in steps:
            channel.settimeout(remaining(deadline))
            command = "part {part} input {input}\n".format(**step)
            output.seek(0, 2)
            channel.sendall(command.encode())
            if replies.readline().strip() != b"ok":
                raise RuntimeError("模拟器未确认器件输入")
            observed = b""
            while step["expect"].encode() not in observed:
                remaining(deadline)
                chunk = output.read(65536)
                if chunk:
                    observed = observed[-len(step["expect"].encode()):] + chunk
                elif process.poll() is not None:
                    raise RuntimeError("运行结束，缺少预期固件输出")
                else:
                    time.sleep(0.05)
            completed.append(step)


def execute(cmd, log, timeout, steps):
    completed = []
    error = None
    if steps:
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            address = probe.getsockname()
        cmd.extend(["--control-tcp", f"{address[0]}:{address[1]}"])
    with open(log, "wb") as stream, subprocess.Popen(
        cmd, stdout=stream, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL
    ) as process:
        try:
            deadline = time.monotonic() + timeout + 30
            if steps:
                drive(address, steps, log, deadline, process, completed)
            process.wait(timeout=remaining(deadline))
        except (RuntimeError, OSError, subprocess.TimeoutExpired) as exc:
            error = str(exc)
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
        return process.returncode, error, completed
