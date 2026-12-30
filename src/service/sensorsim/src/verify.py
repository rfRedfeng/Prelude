"""Run positive and negative controls through the public CLI."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def invoke(*args):
    return subprocess.run([sys.executable, str(ROOT / "src/sensorsim.py"), *args],
                          stdout=subprocess.PIPE, text=True)


def case(folder, board, firmware, timeout, scenario, chip, expected):
    if invoke("check", "--board", board).returncode:
        return {"matched": False, "error": "板描述预检失败"}
    command = ["run", "--board", board, "--firmware", firmware,
               "--chip", chip, "--timeout", str(timeout), "--name", folder]
    if scenario:
        command.extend(["--scenario", scenario])
    run = invoke(*command)
    if not (folder / "meta.json").is_file():
        return {"matched": False, "error": "启动失败，检查模拟器、模型和固件路径"}
    report = invoke("report", folder)
    path = folder / "report.json"
    if not path.is_file():
        return {"matched": False, "error": "报告生成失败"}
    result = json.loads(path.read_text())
    levels = {check["id"]: check["level"] for check in result["checks"]}
    matched = run.returncode == 0 and result["verdict"] == expected
    if expected == "fail":
        matched &= levels.get("wiring.never_used") == "fail" and report.returncode == 1
    else:
        matched &= report.returncode == 0
    if scenario:
        matched &= levels.get("scenario.output") == "pass"
    return {"matched": matched, "verdict": result["verdict"], "report": str(path)}


def wrong_sda(board, gpio, folder):
    source = Path(board).resolve()
    config = json.loads(source.read_text(encoding="utf-8"))
    parts = config["parts"]
    if len(parts) != 1 or config.get("devices") or config.get("wires"):
        raise ValueError("自动错线只支持单个 I2C 器件")
    part = next(iter(parts.values()))
    pins = part["pins"]
    if not {"SDA", "SCL"}.issubset(pins) or gpio in pins.values() or not 0 <= gpio <= 63:
        raise ValueError("需要声明 SDA 和 SCL，且错线 GPIO 应为未用引脚")
    pins["SDA"] = gpio
    model = (source.parent / part["module"]).resolve()
    if model.suffix != ".wasm":
        raise ValueError("错线对照需要 Wasm 模型")
    folder.mkdir()
    shutil.copyfile(model, folder / model.name)
    part["module"] = model.name
    target = folder / "board.json"
    target.write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8")
    return target


def verify(args):
    sensor = ROOT / "examples/sensor"
    if bool(args.board) != bool(args.firmware):
        raise SystemExit("--board 与 --firmware 需一起指定")
    if not args.board and (args.chip != "esp32c3" or args.scenario or args.wrong_sda is not None):
        raise SystemExit("自定义芯片或场景需同时指定板描述和固件")
    base = Path(args.output).resolve()
    base.mkdir(parents=True, exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix="verify-", dir=base))
    firmware = args.firmware or sensor / "i2c_sensor-esp32c3.bin"
    board = args.board or sensor / "board.json"
    cases = {"baseline": (board, None, "pass")}
    if not args.board:
        cases["wrongpin"] = (ROOT / "examples/sensor-wrongpin/board.json", None, "fail")
        cases["temperature"] = (board, sensor / "temperature.json", "pass")
    elif args.scenario:
        cases["scenario"] = (board, args.scenario, "pass")
    if args.wrong_sda is not None:
        try:
            fault = wrong_sda(board, args.wrong_sda, folder / "fault")
        except (KeyError, TypeError, ValueError, OSError, AttributeError) as exc:
            raise SystemExit(f"无法生成错线对照，{exc}")
        cases["wrongpin"] = (fault, None, "fail")
    results = {}
    for name, (config, scenario, expected) in cases.items():
        results[name] = case(folder / name, config, firmware, args.timeout, scenario, args.chip, expected)
    summary = json.dumps(results, ensure_ascii=False, indent=2)
    (folder / "summary.json").write_text(summary, encoding="utf-8")
    print(summary)
    return 0 if all(result["matched"] for result in results.values()) else 1
