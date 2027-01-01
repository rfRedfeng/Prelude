"""Transport tests (protocol v2). No real EDA process, project or firmware is used."""
import asyncio
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import server


class Host:
    """Emulate both response formats of lceda-pro.call over a byte stream."""
    def __init__(self):
        self.stdin = self.stdout = self
        self.requests = []
        self.lines = []
        self.returncode = None
        self.reply = lambda q: {"id": q["id"], "protocolVersion": 2, "ok": True, "data": {"frame": "f"}}

    def write(self, line):
        message = json.loads(line)
        self.requests.append(message)
        if "id" not in message:
            return
        result = {}
        if message["method"] == "tools/call":
            params = message["params"]
            assert params["name"] == "lceda-pro.call"
            call = params["arguments"]
            env = {"ok": True, "path": call["path"]}
            if call["path"] == "session.list":
                env["data"] = [{"session": "s"}]
                result["content"] = [{"type": "text", "text": json.dumps(env)}]
            else:
                assert call["path"] == "invoke"
                env["data"] = self.reply(call["input"]["args"])
                result["structuredContent"] = env
        self.lines.extend([b"host log\n", b'{"id":"other"}\n',
                           json.dumps({"id": message["id"], "result": result}).encode()])

    async def drain(self):
        pass

    async def readline(self):
        return self.lines.pop(0)

    def close(self):
        self.returncode = 0

    async def wait(self):
        return self.returncode


class Tests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.host = Host()
        self.spawn = self.enterContext(patch.object(asyncio, "create_subprocess_exec", return_value=self.host))
        self.client = await self.enterAsyncContext(server.Client())
        self.frame = {"frame": "f", "session": "s"}

    async def test_stdio(self):
        def req(i, method, **params):
            return json.dumps({"jsonrpc": "2.0", "id": i, "method": method, "params": params})
        messages = [
            "not JSON", "[]", req(1, "initialize", protocolVersion="2025-06-18"),
            '{"jsonrpc":"2.0","method":"notifications/initialized"}',
            req(2, "tools/list"), req("a", "tools/call", name="cosim_sessions"),
            req("b", "tools/call", name="cosim_status", arguments={"session": "s"}),
            req(3, "tools/call", name="cosim_stop", arguments={}),
            req(4, "tools/call", name="invoke"), req(5, "unknown"), req(6, "ping"),
        ]
        out = io.BytesIO()
        await server.serve(self.client, io.BytesIO("\n".join(messages).encode()), out)
        replies = [json.loads(row) for row in out.getvalue().splitlines()]
        self.assertEqual([r["id"] for r in replies], [None, None, 1, 2, "a", "b", 3, 4, 5, 6])
        self.assertEqual([r["error"]["code"] for r in replies if "error" in r], [-32700, -32600, -32602, -32601])
        self.assertEqual(replies[2]["result"]["capabilities"], {"tools": {}, "prompts": {}})
        manifest = Path(__file__).resolve().parents[2] / "extension/extension.json"
        self.assertEqual(replies[2]["result"]["serverInfo"]["version"],
                         json.loads(manifest.read_text(encoding="utf-8"))["version"])
        self.assertEqual(len(replies[3]["result"]["tools"]), 23)
        self.assertNotIn("cosim_convert", [t["name"] for t in replies[3]["result"]["tools"]])
        self.assertEqual(json.loads(replies[4]["result"]["content"][0]["text"]), [{"session": "s"}])
        self.assertEqual(replies[5]["result"]["structuredContent"]["frame"], "f")
        self.assertTrue(replies[6]["result"]["isError"])
        self.spawn.assert_awaited_once()
        self.assertEqual(self.spawn.await_args.args[1:], ("--mcp", "stdio"))
        self.assertEqual([r["method"] for r in self.host.requests],
                         ["initialize", "notifications/initialized", "tools/call", "tools/call"])

    async def test_analysis_forwards_session_and_run_scoped_requests(self):
        envelope = {**self.frame, "runId": "R"}
        requests = [
            {"op": "state"},
            {"op": "configure", "net": "VOUT", "negative": "GND", "modules": ["static", "transient", "pid"],
             "ref": "R5", "mcu": "U1", "drive": "PB0", "target": 2.5, "intervalUs": 0.25, "band": 0.04},
            {"op": "configure", "net": "SDA", "modules": ["bus"], "protocol": "i2c", "drive": "SCL",
             "threshold": 1.65, "timeoutUs": 100},
            {"op": "configure", "net": "PWM", "modules": ["plant"], "sensor": "TH1",
             "plant": {"kind": "thermal", "mode": "firmware", "ambientC": 25, "heaterW": 150}},
            {"op": "plant", "plant": {"ambientC": 30}},
            {"op": "pid", "ref": "U1", "kp": 0.25, "ki": 0.0078125, "kd": 1.5, "target": 2.5},
            {"op": "sweep", "ref": "EL1", "name": "value", "dwellUs": 10000, "values": [20, 100, 20]},
            {"op": "sweep", "ref": "C1", "name": "farads", "dwellUs": 1000, "values": [1e-9, 1e-6]},
            {"op": "baseline"}, {"op": "report"}, {"op": "export", "format": "csv"}, {"op": "clear"}, {"op": "disable"},
        ]
        for i, analysis in enumerate(requests):
            arguments = {**envelope, "actionId": str(i), "analysis": analysis}
            await self.client.call("cosim_analysis", arguments)
            call = self.host.requests[-1]["params"]["arguments"]["input"]
            self.assertEqual(call["session"], "s")
            self.assertEqual(call["args"]["method"], "analysis")
            self.assertEqual(call["args"]["params"], {key: val for key, val in arguments.items() if key != "session"})
            self.assertEqual(call["args"]["actionId"], str(i))
        self.spawn.assert_awaited_once()

    async def test_analysis_rejects_invalid_operations_before_connecting(self):
        cfg = {"op": "configure", "net": "VOUT", "modules": ["pwm"]}
        sweep = {"op": "sweep", "ref": "J1", "name": "volts", "dwellUs": 250000, "values": [5, 6]}
        pid = {"op": "pid", "ref": "U1", "kp": 1, "ki": 0.01, "kd": 1.5, "target": 2.5}
        with self.assertRaises(server.ToolError):
            await self.client.call("cosim_analysis", {**self.frame, "analysis": cfg})
        for payload in [
            {}, {"op": "start"}, {"op": "state", "target": 2}, {"op": "export", "format": "js"},
            {"op": "export", "format": "csv", "path": "out.csv"}, {**cfg, "modules": ["plant"]},
            {**cfg, "modules": ["pwm", "pwm"]}, {**cfg, "modules": ["unknown"]}, {**cfg, "intervalUs": 0},
            {**cfg, "modules": ["plant"], "plant": {"kind": "thermal", "ambientC": True}},
            {**cfg, "modules": ["plant"], "plant": {"kind": "motor", "constructor": "foo"}},
            {"op": "plant", "plant": {}}, {**cfg, "modules": ["bus"], "protocol": "spi"},
            {**sweep, "values": [1] * 5}, {**sweep, "values": [1] * 33, "dwellUs": 1},
            {**sweep, "name": "closed"}, {**sweep, "values": []}, {**sweep, "dwellUs": 0},
            {**sweep, "name": "farads", "values": [1e-13]},
            {**pid, "kd": 8.1}, {**pid, "target": float("nan")}, {**pid, "ki": -1}, {**pid, "kp": False},
        ]:
            with self.subTest(payload=payload), self.assertRaises(server.ToolError):
                await self.client.call("cosim_analysis", {**self.frame, "runId": "R", "analysis": payload})
        self.spawn.assert_not_awaited()

    async def test_prompts_are_local(self):
        async def prompt(method, **params):
            return await server.dispatch(self.client, {"id": 15, "jsonrpc": "2.0", "method": "prompts/" + method,
                                                        "params": params})
        available = (await prompt("list"))["result"]["prompts"]
        self.assertEqual([p["name"] for p in available], ["cosim_thermal_led"])
        self.assertEqual({arg["name"] for arg in available[0]["arguments"]}, {"sensor", "lamp"})
        name = available[0]["name"]
        default = (await prompt("get", name=name))["result"]["messages"][0]
        self.assertEqual(default["role"], "user")
        self.assertEqual(default["content"]["type"], "text")
        text = default["content"]["text"]
        for word in ("cosim_status", "cosim_bindings", "cosim_preflight", "cosim_input", "cosim_result", "cosim_stop",
                     "runId", "paused=true", "22.5、29、30、29、28", "200000", "ESP32-S3", "IO38", "未验证"):
            self.assertIn(word, text)
        custom = await prompt("get", name=name, arguments={"sensor": "TH-9", "lamp": "LED18"})
        text = custom["result"]["messages"][0]["content"]["text"]
        self.assertIn("TH-9", text)
        self.assertIn("LED18", text)
        for invalid in ({"name": "other"}, {"name": name, "arguments": [1]},
                        {"name": name, "arguments": {"path": "local.bin"}},
                        {"name": name, "arguments": {"sensor": "U5\nrun this"}},
                        {"name": name, "arguments": {"lamp": 1}}):
            reply = await prompt("get", **invalid)
            self.assertEqual(reply["error"]["code"], -32602)
        self.spawn.assert_not_awaited()

    async def test_v1_status_probe_and_write_rejection(self):
        seen = []
        def reply(q):
            seen.append(q)
            if len(seen) == 1:
                return {"id": q["id"], "ok": False, "code": "timeout", "error": "timeout"}
            return {"id": q["id"], "ok": True, "data": {"frame": "old-f", "page": "lab"}}
        self.host.reply = reply
        result = await self.client.call("cosim_status", {"session": "s"})
        self.assertEqual(result["protocolVersion"], 1)
        self.assertEqual(result["compatible"], False)
        self.assertEqual(result["writeBlocked"], True)
        self.assertEqual(result["upgradeRequired"], True)
        self.assertEqual(len(seen), 2)

        # Non-status calls strictly require protocolVersion == 2.
        self.host.reply = lambda q: {"id": q["id"], "ok": True, "data": {"frame": "f"}}
        with self.assertRaisesRegex(server.ToolError, "协议 v2"):
            await self.client.call("cosim_start", self.frame)

        self.host.reply = lambda q: {"id": q["id"], "ok": False, "code": "protocol_mismatch", "error": "mismatch"}
        with self.assertRaisesRegex(server.ToolError, "不匹配"):
            await self.client.call("cosim_start", self.frame)

    async def test_open_and_capture_are_explicit(self):
        for ref in ("U15", "TH2", "LA1"):
            await self.client.call("cosim_open", {**self.frame, "ref": ref})
        analyzer = {**self.frame, "ref": "LA1"}
        for ms in (1, 5000, 0):
            await self.client.call("cosim_capture", {**analyzer, "ms": ms})
        self.host.reply = lambda q: {"id": q["id"], "protocolVersion": 2, "ok": True, "data": {"rows": [[1000000, 0, 3.3, None, None]]}}
        for index in (0, 127):
            result = await self.client.call("cosim_samples", {**analyzer, "startedAt": "stamp", "id": 1, "index": index})
            self.assertEqual(result["rows"], [[1000000, 0, 3.3, None, None]])
        calls = [m["params"]["arguments"]["input"]["args"] for m in self.host.requests if m["method"] == "tools/call"]
        self.assertEqual([q["method"] for q in calls], ["open"] * 3 + ["capture"] * 3 + ["samples"] * 2)
        self.assertEqual(calls[-1]["params"], {"frame": "f", "ref": "LA1", "startedAt": "stamp", "id": 1, "index": 127})
        self.assertEqual([q["params"]["ref"] for q in calls[:3]], ["U15", "TH2", "LA1"])

    async def test_reject_bad_capture_params_before_spawn(self):
        analyzer = {**self.frame, "ref": "LA1"}
        segment = {**analyzer, "startedAt": "stamp", "id": 1, "index": 0}
        for field, values in (("index", [-1, 128, False, 1.1]), ("id", [0, -1, 1.2, True]),
                              ("startedAt", [" ", 42]), ("ref", [None, ""]), ("ms", [-1, 5001, 0.5, True])):
            for value in values:
                with self.subTest(field=field, value=value), self.assertRaises(server.ToolError):
                    if field == "ms":
                        await self.client.call("cosim_capture", {**analyzer, field: value})
                    else:
                        await self.client.call("cosim_samples", {**segment, field: value})
        for params in (self.frame, {**self.frame, "ref": " "}, {**analyzer, "start": True}):
            with self.assertRaises(server.ToolError):
                await self.client.call("cosim_open", params)
        self.spawn.assert_not_awaited()

    async def test_fixed_code(self):
        literal = "');throw Error('no'); //"
        for method, params in [
            ("place_thermal", {"project": "p", "frame": "f"}),
            ("bindings", {"frame": "f"}),
            ("preflight", {"frame": "f"}),
            ("sheet_preview", {"frame": "f", "ops": [{"op": "set_value", "ref": "R1", "value": "1k"}]}),
            ("sheet_apply", {"frame": "f", "sheetVersion": "sv1-00000000-00000000", "ops": [{"op": "wire", "from": "U1.1", "to": "R1.1"}]}),
            ("open", {"frame": "f", "ref": literal}),
            ("capture", {"frame": "f", "ref": literal, "ms": 10}),
            ("samples", {"frame": "f", "ref": "LA1", "startedAt": literal, "id": 5, "index": 1}),
            ("apply", {"frame": "f", "bindings": {"chip": {"profile": "test", "pins": {"1": literal}}}, "remember": ["chip"]}),
            ("firmware", {"frame": "f", "example": "thermal"}),
            ("firmware", {"frame": "f", "example": "pwm"}),
            ("firmware", {"frame": "f", "example": "displays"}),
            ("firmware", {"frame": "f", "example": "buses"}),
            ("start", {"frame": "f", "paused": True}),
            ("pause", {"frame": "f", "runId": "r1"}),
            ("resume", {"frame": "f", "runId": "r1"}),
            ("page_debug", {"frame": "f", "uid": "U1", "core": 1, "op": "runToPC", "address": 0x40000457}),
            ("advance", {"frame": "f", "us": 250000}),
            ("input", {"frame": "f", "name": literal, "ref": "SW5", "value": 0}),
            ("result", {"frame": "f"}),
            ("stop", {"frame": "f", "runId": "r1"}),
            ("cancel_upload", {"frame": "f"}),
            ("close_page", {"frame": "f"}),
        ]:
            await self.client.call("cosim_" + method, {"session": "s", **params})
            item = self.host.requests[-1]["params"]["arguments"]["input"]
            self.assertEqual(item["session"], "s")
            self.assertEqual(item["extUuid"], "2e5226685b954c85b44a0765bcf6c44b")
            self.assertEqual(item["timeout"], 120000)
            self.assertEqual(item["code"], server.CODE)
            self.assertNotIn(literal, item["code"])
            self.assertEqual(item["args"]["protocolVersion"], 2)
            self.assertEqual(item["args"]["origin"], "mcp")
            self.assertTrue(item["args"]["actionId"])
            self.assertEqual(item["args"]["method"], method)
            self.assertEqual(item["args"]["params"], params)

    async def test_reject_before_spawn(self):
        for name, args in [
            ("invoke", {}), ("cosim_sessions", {"code": "bad"}),
            ("cosim_place_thermal", self.frame),
            ("cosim_place_thermal", {"session": "s", "project": "p"}),
            ("cosim_convert", {"session": "s", "project": "p"}),
            ("cosim_stop", {"session": "s"}), ("cosim_status", {"session": "s", "extUuid": "test"}),
            ("cosim_apply", {**self.frame, "bindings": {"__proto__": {"profile": "ignore", "pins": {}}}}),
            ("cosim_input", {**self.frame, "ref": "X", "name": "x", "value": float("nan")}),
            ("cosim_sheet_apply", {**self.frame, "ops": []}),
            ("cosim_sheet_preview", {**self.frame, "ops": [{"op": "invalid"}]}),
            ("cosim_firmware", {**self.frame, "path": "a.txt"}),
            ("cosim_firmware", {**self.frame, "path": "//remote/f.bin"}),
            ("cosim_firmware", {**self.frame, "path": r"\\remote\f.hex"}),
            ("cosim_firmware", {**self.frame, "path": "f.hex.txt"}),
            ("cosim_firmware", {**self.frame, "hex": "00"}),
            ("cosim_firmware", {**self.frame, "example": "thermal", "path": "f.bin"}),
            ("cosim_firmware", {**self.frame, "example": "unknown"}),
            ("cosim_page_debug", {**self.frame, "uid": "U1", "op": "write"}),
            ("cosim_page_debug", {**self.frame, "uid": "U1", "op": "step", "core": -1}),
            *[("cosim_advance", {**self.frame, "us": n}) for n in (-1, True, 0, 2.5, 250001)],
        ]:
            with self.assertRaises(server.ToolError):
                await self.client.call(name, args)
        self.spawn.assert_not_awaited()

    async def test_firmware_receipt_pins_all_chunks_to_the_same_chip(self):
        sent = []
        def reply(q):
            p = q["params"]
            sent.append(p)
            return {"id": q["id"], "protocolVersion": 2, "ok": True, "data": {
                "ref": "IC8", "uid": "chip-a" if len(sent) == 1 else "chip-b",
                "next": p["offset"] + len(p["hex"]) // 2}}
        self.host.reply = reply
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "same.bin"
            path.write_bytes(b"a" * (2 * server.CHUNK + 1))
            with self.assertRaisesRegex(server.ToolError, "主控"):
                await self.client.call("cosim_firmware", {**self.frame, "ref": "IC8", "path": str(path)})
            self.assertEqual(len(sent), 2)
            self.assertEqual(sent[1]["uid"], "chip-a")
            self.assertEqual(sent[1]["ref"], "IC8")
        self.host.reply = lambda q: {"id": q["id"], "protocolVersion": 2, "ok": True, "data": {"ref": "U1", "uid": "chip-b"}}
        with self.assertRaisesRegex(server.ToolError, "主控"):
            await self.client.call("cosim_firmware", {**self.frame, "example": "thermal", "ref": "IC8"})

    async def test_firmware_chunking(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "教学.bin"
            raw = b"\xab" * (server.CHUNK * 2 + 11)
            path.write_bytes(raw)
            chunks = []
            def accept(q):
                params = q["params"]
                self.assertNotIn("path", params)
                self.assertEqual(params["name"], path.name)
                self.assertEqual(params["offset"], len(chunks) * server.CHUNK)
                block = bytes.fromhex(params["hex"])
                self.assertLessEqual(len(block), 128 * 1024)
                chunks.append(block)
                return {"id": q["id"], "protocolVersion": 2, "ok": True, "data": {**params, "next": params["offset"] + len(block)}}
            self.host.reply = accept
            args = {**self.frame, "path": str(path)}
            receipt = await self.client.call("cosim_firmware", args)
            self.assertEqual(receipt, {"name": path.name, "size": len(raw), "frame": "f", "next": len(raw)})
            self.assertEqual(b"".join(chunks), raw)
            self.host.reply = lambda q: {"id": q["id"], "protocolVersion": 2, "ok": True, "data": {"next": 0}}
            before = len(self.host.requests)
            with self.assertRaisesRegex(server.ToolError, "偏移"):
                await self.client.call("cosim_firmware", args)
            self.assertEqual(len(self.host.requests), before + 1)
            self.host.reply = lambda q: {"id": q["id"], "protocolVersion": 2, "ok": False, "error": q["params"]["hex"]}
            with self.assertRaises(server.ToolError) as caught:
                await self.client.call("cosim_firmware", args)
            self.assertNotIn("abab", str(caught.exception))

    async def test_firmware_chunk_ids_are_distinct_and_repeatable(self):
        ids = []
        def accept(q):
            p = q["params"]
            self.assertEqual(q["actionId"], p["actionId"])
            ids.append(q["actionId"])
            return {"id": q["id"], "protocolVersion": 2, "ok": True,
                    "data": {"ref": "U1", "next": p["offset"] + len(bytes.fromhex(p["hex"]))}}
        self.host.reply = accept
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "image.bin"
            path.write_bytes(b"x" * (server.CHUNK + 1))
            args = {**self.frame, "path": str(path), "ref": "U1", "actionId": "upload-1"}
            for _ in range(2):
                await self.client.call("cosim_firmware", args)
            self.assertEqual(len(set(ids[:2])), 2)
            self.assertEqual(ids[:2], ids[2:])
            self.assertEqual(args["actionId"], "upload-1")

    async def test_intel_hex_transfers_original_bytes(self):
        raw = b":020000040800F2\r\n:0400000001020304F2\r\n:00000001FF\r\n"
        received = bytearray()
        with tempfile.TemporaryDirectory() as folder, patch.object(server, "CHUNK", 13):
            path = Path(folder) / "主控.HeX"
            path.write_bytes(raw)

            def accept(q):
                params = q["params"]
                self.assertNotIn("path", params)
                self.assertEqual(params["name"], path.name)
                self.assertEqual(params["uid"], "chip-a")
                self.assertEqual(params["offset"], len(received))
                self.assertEqual(params["size"], len(raw))
                block = bytes.fromhex(params["hex"])
                self.assertLessEqual(len(block), server.CHUNK)
                received.extend(block)
                return {"id": q["id"], "protocolVersion": 2, "ok": True, "data": {"uid": "chip-a", "next": len(received)}}

            self.host.reply = accept
            receipt = await self.client.call("cosim_firmware", {**self.frame, "uid": "chip-a", "path": str(path)})
            self.assertEqual(received, raw)
            self.assertEqual(receipt, {"frame": "f", "uid": "chip-a", "name": path.name,
                                       "size": len(raw), "next": len(raw)})

    async def test_file_limits(self):
        with tempfile.TemporaryDirectory() as folder:
            for name in ("test.bin", "test.hex"):
                file = Path(folder) / name
                for size in (0, server.MAX_IMAGE + 1):
                    with file.open("wb") as fp:
                        fp.truncate(size)
                    with self.assertRaises(server.ToolError):
                        await self.client.call("cosim_firmware", {**self.frame, "path": str(file)})
            self.spawn.assert_not_awaited()

    async def test_cli_and_example_receipt(self):
        self.host.reply = lambda q: {"id": q["id"], "protocolVersion": 2, "ok": True, "data": {
            "frame": "f", "example": "thermal", "image": {"bytes": [1, 2, 3]}, "hex": "010203"}}
        with patch.object(sys, "stdout", new=io.TextIOWrapper(io.BytesIO())) as stdout:
            status = await server.main(["cosim_firmware", json.dumps({**self.frame, "example": "thermal"})])
            self.assertEqual(status, 0)
            self.assertEqual(json.loads(stdout.buffer.getvalue()), {"frame": "f", "example": "thermal"})

    async def test_errors_and_no_retry(self):
        self.host.reply = lambda q: {"id": "wrong", "protocolVersion": 2, "ok": True}
        with self.assertRaisesRegex(server.ToolError, "不匹配"):
            await self.client.call("cosim_start", self.frame)
        self.host.reply = lambda q: {"id": q["id"], "protocolVersion": 2, "ok": False, "error": "图框已变"}
        with self.assertRaisesRegex(server.ToolError, "图框已变"):
            await self.client.call("cosim_start", self.frame)
        with patch.object(self.client, "_host_call", side_effect=asyncio.TimeoutError) as send:
            with self.assertRaisesRegex(server.ToolError, "超时"):
                await self.client.call("cosim_start", self.frame)
            send.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()
