"""One approved MQTT server per run. Never accept a destination from the network."""

import argparse
import asyncio
import hmac
import ipaddress
import re
import secrets
import ssl
from contextlib import suppress
from threading import Event

from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

HOST = "127.0.0.1"
PORT = 58084
PROTOCOL = "cosim-mqtt-v1"
LOCAL = tuple(map(ipaddress.ip_network, ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"]))


def endpoint(url):
    match = re.fullmatch(r"(mqtts?)://([a-z0-9._-]+|\[[0-9a-f:.]+\])(?::([1-9]\d{0,4}))?", url, re.I | re.ASCII)
    if not match or len(url) > 512:
        raise ValueError("请填写 mqtt://主机:端口 或 mqtts://主机:端口，不带路径和密码")
    scheme, host, number = match.groups()
    host = host.lower()
    secure = scheme.lower() == "mqtts"
    port = int(number or (8883 if secure else 1883))
    if port > 65535:
        raise ValueError("端口应为 1 至 65535")
    if host == "localhost" and not secure:
        host = HOST
    if not secure:
        try:
            ip = ipaddress.IPv4Address(host)
        except ValueError:
            raise ValueError("明文 MQTT 仅允许回环或局域网 IPv4 地址") from None
        if host != HOST and not any(ip in net for net in LOCAL):
            raise ValueError("公网服务器请使用 mqtts:// 并验证 TLS 证书")
    elif host.startswith("["):
        host = str(ipaddress.IPv6Address(host[1:-1]))
    elif len(host) > 253 or not all(re.fullmatch(r"[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?", label)
                                    for label in host.split(".")):
        raise ValueError("主机名格式无效")
    return host, port, secure


class Forward:
    def __init__(self, url):
        self.host, self.port, self.secure = endpoint(url)
        self.url = url
        self.stop = Event()
        self.busy = False
        self.code = ""
        self.status = "等待启动"
        self.sent = self.received = 0

    def check(self, connection, request):
        if request.path != "/mqtt" or request.headers.get_all("Host") != [f"{HOST}:{PORT}"]:
            return connection.respond(404, "Not found\n")
        if self.busy or self.stop.is_set():
            return connection.respond(409, "Busy\n")

    async def handle(self, ws):
        if self.busy or self.stop.is_set() or ws.subprotocol != PROTOCOL:
            await ws.close(1008, "Not available")
            return
        self.busy = True
        writer = None
        paired = False
        try:
            hello = await asyncio.wait_for(ws.recv(), timeout=5)
            expected = f"COSIM {self.code} {self.url}".encode()
            if not self.code or not isinstance(hello, str) or not hmac.compare_digest(expected, hello.encode()):
                await ws.close(1008, "Check pairing and target")
                return
            paired = True
            self.code = ""
            self.status = "连接 MQTT 服务器中"
            tls = ssl.create_default_context() if self.secure else None
            reader, writer = await asyncio.wait_for(
                asyncio.open_connection(self.host, self.port, ssl=tls,
                                        server_hostname=self.host if tls else None,
                                        limit=65536), timeout=8)
            await ws.send("OK")
            self.status = "已接通 TLS 通道" if tls else "已接通 TCP 通道"

            async def to_tcp():
                async for data in ws:
                    if not isinstance(data, bytes) or not data:
                        await ws.close(1003, "Binary MQTT packets only")
                        return
                    writer.write(data)
                    await asyncio.wait_for(writer.drain(), timeout=10)
                    self.sent += len(data)

            async def from_tcp():
                while data := await reader.read(16384):
                    await ws.send(data)
                    self.received += len(data)

            tasks = [asyncio.create_task(fn()) for fn in (to_tcp, from_tcp)]
            try:
                done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                for task in done:
                    task.result()
            finally:
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
        except ssl.SSLError:
            self.status = "TLS 握手失败，请检查证书和服务器域名"
        except (OSError, asyncio.TimeoutError, ConnectionClosed):
            if paired:
                self.status = "与服务器或仿真器的连接已断开"
        finally:
            if writer:
                writer.close()
                with suppress(OSError, asyncio.TimeoutError):
                    await asyncio.wait_for(writer.wait_closed(), timeout=2)
            if paired:
                self.stop.set()
            self.busy = False

    async def run(self, ready=None):
        try:
            async with serve(self.handle, HOST, PORT, subprotocols=[PROTOCOL], process_request=self.check,
                             compression=None, server_header=None, open_timeout=5, close_timeout=1,
                             max_size=65536, max_queue=8, write_limit=65536):
                self.code = secrets.token_hex(16)
                self.status = "等待插件配对"
                if ready:
                    ready(self)
                while not self.stop.is_set():
                    await asyncio.sleep(0.05)
        finally:
            self.stop.set()
            self.code = ""


def main():
    parser = argparse.ArgumentParser(description="EDA-Cosim MQTT TCP/TLS 转接，仅监听本机")
    parser.add_argument("target", help="mqtt://127.0.0.1:51883 或 mqtts://域名:8883")
    args = parser.parse_args()
    try:
        bridge = Forward(args.target)
        asyncio.run(bridge.run(lambda service: print("TOKEN", service.code, flush=True)))
    except (OSError, ValueError) as error:
        parser.error(str(error))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
