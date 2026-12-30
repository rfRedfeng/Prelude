"""Synthetic report inputs cover false positives without storing device logs."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class ReportTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.meta = {"board": str(ROOT / "examples/sensor/board.json"), "chip": "esp32c3",
                     "firmware": "test.bin", "duration_s": 1, "emu": "1.2.0", "exit_code": 0}
        self.messages = [
            {"Register": {"claims": [{"what": {"I2c": {"addr": 68}}}]}},
            {"RegisterAck": {"accepted": True}},
            {"BusRequest": {"op": {"I2c": {"addr": 68, "write": [1]}}, "correlation_id": 1}},
            {"BusReply": {"correlation_id": 1, "ack": True}},
        ]

    def check_result(self, expected, extra=""):
        (self.folder / "meta.json").write_text(json.dumps(self.meta))
        (self.folder / "firmware.log").touch()
        events = [json.dumps({"part": "sensor", "msg": msg}) for msg in self.messages]
        (self.folder / "events.jsonl").write_text("\n".join(events) + "\n" + extra)
        proc = subprocess.run(["bash", "bin/sensorsim", "report", self.folder],
                              cwd=ROOT, capture_output=True)
        result = json.loads((self.folder / "report.json").read_text())
        self.assertEqual(result["verdict"], expected)
        self.assertEqual(proc.returncode, int(expected != "pass"))

    def test_normal(self):
        self.check_result("pass")

    def test_rejected(self):
        self.messages[1]["RegisterAck"]["accepted"] = False
        self.check_result("fail")

    def test_timeout(self):
        self.meta["exit_code"] = 124
        self.check_result("fail")

    def test_missing_reply(self):
        self.messages.pop()
        self.check_result("fail")

    def test_no_requests(self):
        self.messages = self.messages[:2]
        self.check_result("unknown")

    def test_no_acknowledgment_of_registration(self):
        del self.messages[1]
        self.check_result("unknown")

    def test_truncated(self):
        self.check_result("unknown", "{")

    def test_missing_step(self):
        self.meta["steps"] = [{"expect": "alarm"}]
        self.check_result("fail")

    def test_scan_only(self):
        self.messages[2]["BusRequest"]["op"]["I2c"]["write"] = []
        self.check_result("unknown")
