"""Build a standalone SensorSim skill using a strict source allowlist."""
from pathlib import Path
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
FILES = (
    "LICENSE", "AGENTS.md", "PROJECT.md", "README.md", "bin/sensorsim",
    "src/sensorsim.py", "src/scenarios.py", "src/verify.py", "tools/setup.py",
    "schemas/board.schema.json", "schemas/report.schema.json", "docs/判定规则.md", "docs/开源发布与完善计划.md",
    "examples/sensor/temperature.json",
)
BOARDS = ("sensor", "sensor-wrongpin", "co2", "button", "thermometer")


def build():
    folder = ROOT / "out"
    folder.mkdir(exist_ok=True)
    archive = folder / "sensorsim-skill.zip"
    files = {name: name for name in FILES}
    files["SKILL.md"] = "skills/sensorsim/SKILL.md"
    for board in BOARDS:
        name = f"examples/{board}/board.json"
        files[name] = name
        if board != "sensor-wrongpin":
            name = f"examples/{board}/README.md"
            files[name] = name
    with tempfile.TemporaryDirectory(dir=folder) as temp:
        target = Path(temp) / archive.name
        with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as bundle:
            for name, source in files.items():
                if name == "README.md":
                    readme = (ROOT / source).read_text(encoding="utf-8")
                    bundle.writestr("sensorsim/README.md", readme.replace("skills/sensorsim/SKILL.md", "SKILL.md"))
                else:
                    bundle.write(ROOT / source, f"sensorsim/{name}")
        target.replace(archive)
    print(archive)


if __name__ == "__main__":
    build()
