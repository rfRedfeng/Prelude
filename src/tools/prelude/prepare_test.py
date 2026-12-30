"""Offline regression tests for prepare.py (run as a script)."""
import hashlib
import tempfile
import unittest
import zipfile
from pathlib import Path

import prepare


class InputTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.package = self.dir / "sample.eext"
        self.payload = b"example"
        self.key = hashlib.sha256(self.payload).hexdigest()
        self.first = self.dir / "lab/one"
        self.second = self.dir / "lab/two"
        self.entries = {self.first: self.key, self.second: self.key}
        with zipfile.ZipFile(self.package, "w") as archive:
            archive.writestr("dist/example.bin", self.payload)
            archive.writestr("dist/../../not-an-output", b"unknown")

    def test_allowlist_and_duplicate_inputs(self):
        prepare.restore(self.package, self.entries, check_only=True)
        self.assertFalse(self.first.exists())
        prepare.restore(self.package, self.entries)
        self.assertEqual(self.first.read_bytes(), self.payload)
        self.assertEqual(self.second.read_bytes(), self.payload)
        self.assertFalse((self.dir / "not-an-output").exists())
        prepare.restore(self.package, self.entries)

    def test_reject_cache_conflict_and_traversal(self):
        self.first.parent.mkdir()
        self.first.write_bytes(b"local")
        with self.assertRaises(ValueError):
            prepare.restore(self.package, self.entries)
        self.assertEqual(self.first.read_bytes(), b"local")
        self.assertFalse(self.second.exists())
        with self.assertRaises(ValueError):
            prepare.output(Path("lab/../other"))

    def test_missing_digest_rejected_before_writes(self):
        self.entries[self.second] = "0" * 64
        with self.assertRaises(ValueError):
            prepare.restore(self.package, self.entries)
        self.assertFalse(self.first.exists())


if __name__ == "__main__":
    unittest.main()
