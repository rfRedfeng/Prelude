"""CLI acceptance tests using only scripted replies (unified protocol v2). Never start an EDA host."""
import asyncio
from copy import deepcopy
import json
import unittest
from unittest.mock import patch

import run_case
from server import ToolError

BASE = ["--session", "private-session", "--project", "private-project"]
FRAME = ["--frame", "private-frame"]
SOURCE = ["--source", FRAME[-1]]


class FakeClient:
    def __init__(self):
        self.calls = []
        self.status = dict(protocolVersion=2, page="schematic", capabilities={"schematicRun": True}, project=BASE[-1], source=SOURCE[-1], frame=FRAME[-1],
                           state="idle", running=False, hostActive=False)
        self.bindings = {
            "rows": [{"ref": "U2", "choice": {"profile": "s"}}, {"ref": "LED1", "choice": {"profile": "l"}}],
            "models": [{"id": "s", "category": "sensor"}, {"id": "l", "category": "led"}],
        }
        self.data = {
            "mode": "unified", "clock": "unified", "runId": "run-test-1", "sampleSeq": 1,
            "state": "paused", "us": 0, "advancedUs": 0, "uart": "private-log\n",
            "sensor": {"ref": "U2", "reads": 0, "inputs": [{"name": "temperature", "value": 0}]},
            "leds": [{"ref": "D8", "lit": False}, {"ref": "LED1", "lit": False, "ma": 0}],
            "pins": [{"io": 6}, {"io": 7, "mode": "输出", "connected": True, "high": False, "volts": 0}],
            "warnings": ["private-warning"], "log": [],
        }
        self.errors = set()
        self.after = lambda step, data: None
        self.stopped = True
        self.step = 0
        self.lit = False

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return None

    async def call(self, name, args):
        method = name.removeprefix("cosim_")
        assert args["session"] == BASE[1]
        if method != "status":
            assert args["frame"] == FRAME[1]
        self.calls.append((method, args))
        if method in self.errors:
            raise ToolError("private-id private-file.bin private-firmware-bytes")
        if method == "status":
            return dict(self.status)
        if method == "bindings":
            return self.bindings
        if method == "preflight":
            return self.preflight
        if method == "firmware":
            return {"name": "private-file.bin", "size": 10}
        if method == "start":
            assert args.get("paused") is True
            return deepcopy(self.data)
        if method == "input":
            assert args["runId"] == "run-test-1"
            assert args["ref"] == "U2" and args["name"] == "temperature"
            self.temp = args["value"]
            return deepcopy(self.data)
        if method == "advance":
            assert args["runId"] == "run-test-1"
            self.step += 1
            d = self.data
            d["us"] += args["us"]
            d["advancedUs"] = args["us"]
            d["sampleSeq"] += 1
            d["sensor"]["inputs"][0]["value"] = self.temp
            d["sensor"]["reads"] += 2
            if self.temp >= 30:
                self.lit = True
            if self.temp <= 28:
                self.lit = False
            d["leds"][1].update(lit=self.lit, ma=3.514 if self.lit else 0)
            d["pins"][1].update(high=self.lit, volts=3.195 if self.lit else 0)
            line = f"I ({d['us']}) THERMO: T={self.temp:.2f} C GPIO7={int(self.lit)} LED={'ON' if self.lit else 'OFF'}"
            d["log"].append(line)
            d["uart"] += line + "\r\n"
            self.after(self.step, d)
            return deepcopy(d)
        if method == "result":
            assert args["runId"] == "run-test-1"
            return deepcopy(self.data)
        if method == "stop":
            assert args["runId"] == "run-test-1"
            return {"stopped": self.stopped}
        raise AssertionError(method)


class CaseTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.spawn = self.enterContext(patch.object(asyncio, "create_subprocess_exec", side_effect=AssertionError))
        self.fake = FakeClient()
        self.client = self.enterContext(patch.object(run_case, "Client", return_value=self.fake))

    async def check(self, extra=FRAME):
        report = await run_case.main(BASE + extra)
        self.assertNotIn("private", json.dumps(report, allow_nan=False))
        self.spawn.assert_not_called()
        return report

    def methods(self):
        return [method for method, _ in self.fake.calls]

    async def test_schematic(self):
        result = await self.check()
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["clock"], "unified")
        self.assertEqual(result["preflight"], "unavailable")
        self.assertTrue(result["stopped"])
        self.assertEqual(result["runId"], "run-test-1")
        self.assertEqual([row["led"]["lit"] for row in result["steps"]], [False, False, True, True, False])
        self.assertEqual([row["temperature"] for row in result["steps"]], [22.5, 29, 30, 29, 28])
        self.assertEqual(result["steps"][-1]["us"], 1000000)
        self.assertEqual(self.methods(), ["status", "bindings", "firmware", "start", "result"] +
                         ["input", "advance"] * 5 + ["stop"])
        self.assertEqual(dict(self.fake.calls)["firmware"]["example"], "thermal")

    async def test_retired_lab_rejected(self):
        self.fake.status.update(page="lab", source=None)
        result = await self.check()
        self.assertFalse(result["ok"], result)
        self.assertNotIn("convert", self.methods())
        self.assertNotIn("apply", self.methods())
        self.assertNotIn("place_thermal", self.methods())

    async def test_preflight_blocks_before_upload_and_does_not_imply_native_erc(self):
        self.fake.status["capabilities"] = {"preflight": True, "schematicRun": True}
        self.fake.preflight = {"frame": FRAME[1], "ok": False, "nativeErc": "not-run",
                               "issues": [{"code": "empty-value", "ref": "private-ref", "property": "Value"}]}
        result = await self.check()
        self.assertFalse(result["ok"])
        self.assertEqual(result["preflight"], "blocked")
        self.assertEqual(result["nativeErc"], "not-run")
        self.assertEqual(self.methods(), ["status", "bindings", "preflight"])

    async def test_partial_simulation_is_not_full_acceptance(self):
        self.fake.status["capabilities"] = {"preflight": True, "schematicRun": True}
        self.fake.preflight = {"frame": FRAME[1], "ok": True, "nativeErc": "not-run",
                               "issues": [], "omitted": ["private-ref"]}
        result = await self.check()
        self.assertFalse(result["ok"])
        self.assertEqual(result["preflight"], "partial")
        self.assertNotIn("private-ref", str(result))
        self.assertEqual(self.methods(), ["status", "bindings", "preflight"])

    async def test_schematic_preflight_is_separate_from_client_checks(self):
        self.fake.status["capabilities"] = {"preflight": True, "schematicRun": True}
        self.fake.preflight = {"frame": FRAME[1], "ok": True, "nativeErc": "not-run", "issues": []}
        result = await self.check()
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["preflight"], "passed")
        self.assertEqual(result["nativeErc"], "not-run")
        self.assertEqual(result["nativePlayback"], "not-run")

    async def test_direct_schematic_has_no_conversion(self):
        self.fake.status.update(page="schematic", source=FRAME[1], capabilities={})
        self.assertFalse((await self.check())["ok"])
        self.fake.status.update(capabilities={"schematicRun": True})
        self.assertTrue((await self.check())["ok"])
        self.assertNotIn("convert", self.methods())
        self.assertIn("start", self.methods())

    async def test_source_and_local_image(self):
        self.fake.status["page"] = "schematic"
        report = await self.check(SOURCE + ["--firmware", "private-file.bin"])
        self.assertTrue(report["ok"], report)
        self.assertEqual(self.methods()[:3], ["status", "bindings", "firmware"])
        upload = dict(self.fake.calls)["firmware"]
        self.assertNotIn("example", upload)
        self.assertEqual(upload["path"], "private-file.bin")

    async def test_bad_targets_before_host(self):
        for extra in ([], SOURCE + FRAME, FRAME + ["--private"], ["--source", ""]):
            self.assertFalse((await self.check(extra))["ok"])
        self.client.assert_not_called()

    async def test_status_blocks_writes(self):
        for key, value in (("project", "wrong"), ("frame", "wrong"), ("page", "draft"), ("page", "unpaired"),
                           ("running", True), ("hostActive", True), ("state", "running"), ("protocolVersion", 1)):
            with self.subTest(key=key), patch.dict(self.fake.status, {key: value}):
                self.fake.calls.clear()
                report = await self.check()
                self.assertFalse(report["ok"])
                self.assertEqual(self.methods(), ["status"])
                if value == "draft":
                    self.assertIn("绑定", report["error"])
        self.fake.calls.clear()
        self.fake.status.update(page="schematic", source="wrong")
        self.assertFalse((await self.check(SOURCE))["ok"])
        self.assertEqual(self.methods(), ["status"])

    async def test_reject_old_page(self):
        self.fake.status.update(page="schematic")
        self.fake.status.update(page="paired")
        self.assertFalse((await self.check(SOURCE))["ok"])
        self.assertEqual(self.methods(), ["status"])

    async def test_binding_mismatch(self):
        self.fake.bindings["rows"][1]["choice"]["profile"] = "s"
        self.assertFalse((await self.check())["ok"])
        self.assertNotIn("firmware", self.methods())

    async def test_failure_and_cleanup(self):
        self.fake.errors.update(["advance", "stop"])
        report = await self.check()
        self.assertFalse(report["ok"])
        self.assertIn("stopError", report)
        self.assertEqual(report["stage"], "advance")
        self.assertEqual(self.methods().count("advance"), 1)
        self.assertEqual(self.methods()[-1], "stop")

    async def test_rejected_start_does_not_stop_another_run(self):
        self.fake.errors.add("start")
        report = await self.check()
        self.assertFalse(report["ok"])
        self.assertNotIn("stop", self.methods())

    async def test_stop_failure(self):
        self.fake.stopped = False
        result = await self.check()
        self.assertFalse(result["ok"])
        self.assertEqual(result["stage"], "stop")

    async def test_no_old_serial(self):
        def repeat(step, data):
            if step == 4:
                data["log"].pop()
                data["uart"] = data["uart"].rsplit("I (", 1)[0]
        self.fake.after = repeat
        result = await self.check()
        self.assertFalse(result["ok"])
        self.assertEqual(result["step"], 4)
        self.assertEqual(result["outcome"], "unverified")
        self.assertEqual(result["steps"][-1]["failed"], ["serial"])
        self.assertTrue(result["stopped"])

    async def test_independent_observations(self):
        mutations = {
            "current": lambda d: d["leds"][1].update(ma=0),
            "lamp": lambda d: d["leds"][1].update(lit=False),
            "gpio": lambda d: d["pins"][1].update(high=False),
            "output": lambda d: d["pins"][1].update(mode="输入"),
            "voltage": lambda d: d["pins"][1].update(volts=0),
            "clock": lambda d: d.update(us=d["us"] - 1),
            "sampleSeq": lambda d: d.update(sampleSeq=d["sampleSeq"] - 1),
            "newReads": lambda d: d["sensor"].update(reads=d["sensor"]["reads"] - 2),
            "temperature": lambda d: d["sensor"]["inputs"][0].update(value=29),
        }
        for key, mutate in mutations.items():
            with self.subTest(key=key):
                self.fake = self.client.return_value = FakeClient()
                self.fake.after = lambda step, data: mutate(data) if step == 3 else None
                report = await self.check()
                self.assertEqual(report["outcome"], "failed")
                self.assertTrue(result_stopped := report["stopped"])
                self.assertEqual(report["steps"][-1]["failed"], [key])

    async def test_uart_only_and_truncated_history(self):
        def truncate(_, data):
            data["log"].clear()
            data["uart"] = data["uart"][-70:]
        self.fake.after = truncate
        result = await self.check()
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["steps"][3]["serial"]["temperature"], 29)

    async def test_missing_value_not_treated_as_zero(self):
        self.fake.after = lambda _, d: d["leds"][1].update(ma=None)
        report = await self.check()
        self.assertEqual(report["outcome"], "unverified")
        self.assertTrue(report["stopped"])


if __name__ == "__main__":
    unittest.main()
