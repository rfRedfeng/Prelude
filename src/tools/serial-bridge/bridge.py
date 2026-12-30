"""One local WebSocket session to one user-selected serial port or private PTY."""

import argparse
import asyncio
from contextlib import contextmanager, suppress
import hmac
import os
import re
import secrets
import sys
from threading import Event
from time import monotonic

import serial
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

HOST = "127.0.0.1"
PORT = 49623
PATH = "/serial"
URL = f"ws://{HOST}:{PORT}{PATH}"
BAUDS = (9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600)
LIMIT = 1024


class Pty:
    """Keep the slave open so a temporarily absent peer doesn't cause EIO."""

    def __init__(self, master, slave):
        import tty

        self.master = master
        self.slave = slave
        self.name = os.ttyname(slave)
        tty.setraw(slave)
        os.set_blocking(master, False)

    def read(self, size):
        try:
            return os.read(self.master, size)
        except BlockingIOError:
            return b""

    def write(self, data):
        import select

        view = memoryview(data)
        deadline = monotonic() + 2
        while view:
            remaining = deadline - monotonic()
            if remaining <= 0 or not select.select([], [self.master], [], remaining)[1]:
                raise TimeoutError("PTY 写入超时")
            try:
                view = view[os.write(self.master, view):]
            except BlockingIOError:
                continue
        return len(data)

    def reset(self):
        import termios

        for fd in (self.master, self.slave):
            termios.tcflush(fd, termios.TCIOFLUSH)


@contextmanager
def open_port(name, baud):
    if name is None:
        if os.name != "posix":
            raise ValueError("本系统需要选择已有的虚拟串口")
        import pty

        master, slave = pty.openpty()
        try:
            yield Pty(master, slave)
        finally:
            os.close(master)
            os.close(slave)
    else:
        if os.name == "nt" and not re.fullmatch(r"COM[1-9]\d*", name, re.I):
            raise ValueError("请选择有效的 COM 口")
        with serial.Serial(name, baud, timeout=0, write_timeout=2) as port:
            yield port


def discard(port):
    if isinstance(port, Pty):
        port.reset()
    else:
        port.reset_input_buffer()
        port.reset_output_buffer()


class Bridge:
    """Single-use listener. Start a new instance (and code) for the next run."""

    def __init__(self, name, baud=115200):
        self.name = name
        self.baud = baud
        self.status = "正在启动"
        self.code = ""
        self.to_serial = self.to_eda = 0
        self.stop = Event()
        self.busy = False
        self.failure = ""

    def check_request(self, connection, request):
        if request.path != PATH or request.headers.get_all("Host") != [f"{HOST}:{PORT}"]:
            return connection.respond(404, "Not found\n")
        if self.busy or self.stop.is_set():
            return connection.respond(409, "Busy\n")
        return None

    async def send_serial(self, ws):
        try:
            while not self.stop.is_set():
                block = self.port.read(LIMIT)
                if block:
                    await ws.send(block)
                    self.to_eda += len(block)
                await asyncio.sleep(0 if block else 0.005)
        except ConnectionClosed:
            pass
        except OSError:
            self.failure = "串口读取失败，请检查串口连接"
            await ws.close(1011, "Serial read failed")

    async def handle(self, ws):
        # Two upgrades can race. Check ownership again after the HTTP upgrade.
        if self.busy or self.stop.is_set():
            await ws.close(1008, "Busy")
            return
        self.busy = True
        authorized = False
        try:
            hello = await asyncio.wait_for(ws.recv(), 5)
            expected = ("COSIM " + self.code).encode()
            if not self.code or not isinstance(hello, str) or not hmac.compare_digest(hello.encode(), expected):
                await ws.close(1008, "Invalid code")
                return
            authorized = True
            self.code = ""
            discard(self.port)
            await ws.send("OK")
            self.status = "已连接"
            sender = asyncio.create_task(self.send_serial(ws))
            try:
                async for data in ws:
                    if self.stop.is_set():
                        break
                    if data == "PING":
                        await ws.send("PONG")
                    elif not isinstance(data, bytes) or not 1 <= len(data) <= LIMIT:
                        await ws.close(1003, "Binary data required")
                        break
                    else:
                        # One bounded write at a time. Backpressure propagates
                        # to the SDK instead of an unbounded host-side queue.
                        count = await asyncio.to_thread(self.port.write, data)
                        if count != len(data):
                            raise OSError("Serial short write")
                        self.to_serial += count
            finally:
                sender.cancel()
                with suppress(asyncio.CancelledError):
                    await sender
        except TimeoutError:
            if authorized:
                self.failure = "串口写入超时，请检查另一端"
            else:
                await ws.close(1008, "Handshake timeout")
        except ConnectionClosed:
            pass
        except OSError:
            self.failure = "串口读写失败，请检查串口连接"
            await ws.close(1011, "Serial I/O failed")
        finally:
            if authorized:
                self.stop.set()
            self.busy = False

    async def run(self, ready=None):
        try:
            with open_port(self.name, self.baud) as port:
                self.port = port
                self.name = port.name
                try:
                    async with serve(
                        self.handle, HOST, PORT, process_request=self.check_request,
                        compression=None, server_header=None, open_timeout=5,
                        close_timeout=1, max_size=LIMIT, max_queue=8, write_limit=8192,
                    ):
                        self.code = secrets.token_hex(16)
                        self.status = "等待 EDA 连接"
                        if ready:
                            ready(self)
                        while not self.stop.is_set():
                            await asyncio.sleep(0.05)
                finally:
                    with suppress(OSError):
                        discard(port)
        finally:
            self.stop.set()
            self.code = ""
            self.status = self.failure or "已停止，请重新启动以获取新连接码"


def show_ready(bridge):
    print("URL", URL)
    print("PORT", bridge.name)
    print("BAUD", bridge.baud)
    print("TOKEN", bridge.code, flush=True)


def main():
    parser = argparse.ArgumentParser(description="EDA-Cosim 本机串口桥。不带参数启动图形界面。")
    choice = parser.add_mutually_exclusive_group()
    choice.add_argument("--port", help="已有虚拟串口对的 A 端，例如 COM5")
    choice.add_argument("--pty", action="store_true", help="在 Linux 或 macOS 上新建伪串口")
    parser.add_argument("--baud", choices=BAUDS, type=int, default=115200)
    args = parser.parse_args()
    if args.port is None and not args.pty:
        try:
            from gui import launch
        except ModuleNotFoundError:
            parser.error("无法加载 Tk 界面，可使用 --port 或 --pty 运行命令行版")
        launch(args.baud)
        return 0
    try:
        bridge = Bridge(args.port, args.baud)
        asyncio.run(bridge.run(show_ready))
    except KeyboardInterrupt:
        pass
    except (OSError, ValueError) as exc:
        print(f"启动失败，检查串口和本机端口 {PORT}。{exc}", file=sys.stderr)
        return 1
    print(f"EDA to serial {bridge.to_serial} B, serial to EDA {bridge.to_eda} B")
    if bridge.failure:
        print(bridge.failure, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
