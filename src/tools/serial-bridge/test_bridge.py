"""End-to-end tests confined to loopback and a new private pseudo terminal."""

import asyncio
import os
from pathlib import Path
import sys
import unittest

import serial
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed, InvalidStatus

from bridge import URL, discard, open_port


def local(url=URL):
    return connect(url, proxy=None, compression=None, open_timeout=2, close_timeout=1)


@unittest.skipUnless(os.name == "posix", "需要 POSIX PTY")
class ExistingPortTests(unittest.TestCase):
    def test_explicit_port_and_buffer_reset(self):
        import pty
        import select

        master, slave = pty.openpty()
        self.addCleanup(os.close, master)
        self.addCleanup(os.close, slave)
        with open_port(os.ttyname(slave), 115200) as port:
            os.write(master, b"stale")
            self.assertTrue(select.select([port], [], [], 1)[0])
            discard(port)
            self.assertEqual(port.read(1024), b"")
            os.write(master, b"from peer")
            self.assertTrue(select.select([port], [], [], 1)[0])
            self.assertEqual(port.read(1024), b"from peer")
            port.write(b"from serial")
            self.assertTrue(select.select([master], [], [], 1)[0])
            self.assertEqual(os.read(master, 1024), b"from serial")


@unittest.skipUnless(os.name == "posix", "需要 POSIX PTY")
class SerialBridgeTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.process = await asyncio.create_subprocess_exec(
            sys.executable, "-B", str(Path(__file__).with_name("bridge.py")), "--pty",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        )
        self.addAsyncCleanup(self.stop_process)
        info = {}
        for _ in range(4):
            data = await asyncio.wait_for(self.process.stdout.readline(), 5)
            if not data:
                self.fail((await self.process.stderr.read()).decode())
            name, value = data.decode().strip().split(" ", 1)
            info[name] = value
        self.assertEqual(info["URL"], URL)
        self.assertEqual(info["BAUD"], "115200")
        self.assertTrue(info["PORT"].startswith("/dev/"))
        self.assertTrue(len(info["TOKEN"]) == 32 and all(ch in "0123456789abcdef" for ch in info["TOKEN"]))
        self.hello = "COSIM " + info["TOKEN"]
        self.serial = serial.Serial(info["PORT"], baudrate=115200, timeout=1, write_timeout=1)
        self.addCleanup(self.serial.close)

    async def stop_process(self):
        if self.process.returncode is None:
            self.process.kill()
            await self.process.wait()

    async def authorize(self, ws):
        await ws.send(self.hello)
        self.assertEqual(await asyncio.wait_for(ws.recv(), 2), "OK")

    async def finished(self):
        await asyncio.wait_for(self.process.wait(), 4)
        self.assertEqual(self.process.returncode, 0)
        self.assertEqual(await self.process.stderr.read(), b"")
        result = await self.process.stdout.read()
        self.assertNotIn(self.hello[6:].encode(), result)
        return result

    async def test_cross_process_raw_serial_bytes(self):
        self.serial.write(b"discard before login")
        async with local() as ws:
            await self.authorize(ws)
            await ws.send("PING")
            self.assertEqual(await asyncio.wait_for(ws.recv(), 2), "PONG")
            # Include CR/LF, NUL, XON/XOFF and all 8-bit byte values.
            outgoing = bytes(range(256)) * 4
            await ws.send(outgoing)
            self.assertEqual(await asyncio.to_thread(self.serial.read, len(outgoing)), outgoing)
            incoming = bytes(range(255, -1, -1)) * 10
            self.assertEqual(self.serial.write(incoming), len(incoming))
            received = bytearray()
            while len(received) < len(incoming):
                chunk = await asyncio.wait_for(ws.recv(), 2)
                self.assertIsInstance(chunk, bytes)
                self.assertLessEqual(len(chunk), 1024)
                received.extend(chunk)
            self.assertEqual(received, incoming)
        self.assertIn(b"EDA to serial 1024 B, serial to EDA 2560 B", await self.finished())

    async def test_path_auth_single_client_and_shutdown(self):
        with self.assertRaises(InvalidStatus) as bad:
            async with local(URL + "?extra=1"):
                pass
        self.assertEqual(bad.exception.response.status_code, 404)
        for invalid in ("COSIM wrong", self.hello.encode(), "PING"):
            async with local() as ws:
                await ws.send(invalid)
                with self.assertRaises(ConnectionClosed):
                    await asyncio.wait_for(ws.recv(), 2)
                self.assertEqual(ws.close_code, 1008)
        self.assertEqual(self.serial.in_waiting, 0)
        async with local() as ws:
            await self.authorize(ws)
            with self.assertRaises(InvalidStatus) as busy:
                async with local():
                    pass
            self.assertEqual(busy.exception.response.status_code, 409)
            await ws.send("not serial data")
            with self.assertRaises(ConnectionClosed):
                await asyncio.wait_for(ws.recv(), 2)
            self.assertEqual(ws.close_code, 1003)
        self.assertIn(b"EDA to serial 0 B, serial to EDA 0 B", await self.finished())

    async def test_oversized_message_terminates_session(self):
        async with local() as ws:
            await self.authorize(ws)
            await ws.send(bytes(1025))
            with self.assertRaises(ConnectionClosed):
                await asyncio.wait_for(ws.recv(), 2)
            self.assertEqual(ws.close_code, 1009)
        self.assertIn(b"EDA to serial 0 B, serial to EDA 0 B", await self.finished())


if __name__ == "__main__":
    unittest.main()
