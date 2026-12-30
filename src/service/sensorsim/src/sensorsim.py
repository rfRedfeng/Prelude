#!/usr/bin/env python3
"""SensorSim v0.3 — 传感器仿真测试台

子命令：
  check   --board <json>                       校验板描述 + 接线预检
  run     --board <json> --firmware <bin> --chip <c3|c6|...> [--timeout 20]
  report  <run_dir>                            事件流 -> report.json / report.md
  verify  [--board <json> --firmware <bin>]   示例或自定义回归
  shapes  <events.jsonl>                       打印事件结构

只用标准库；所有输出机器可读（JSON）；失败给退出码。
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import statistics
import subprocess
import sys
import time

import scenarios
from verify import verify

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EMU_PINNED = os.path.join(ROOT, "emu")

# 事件格式（esp-emu 1.2.0 实测）：
#   {"dir":"to_part|from_part","part":"name","t_ns":<int>,"msg":{"<Kind>":{...}}}
#   BusRequest  {"correlation_id":N,"op":{"I2c":{"addr":67,"bus":0,"continues":false,"read_len":6,"write":[44,6]}}}
#   BusReply    {"ack":true,"correlation_id":N,"data":[...],"op":1}
#   Register    {"claims":[{"what":{"I2c":{"addr":68,"scl_pin":6,"sda_pin":5}}}],"name":"sht31","proto_version":1}


def die(msg, code=2):
    print(f"[sensorsim] {msg}", file=sys.stderr)
    sys.exit(code)


def find_emu():
    if os.path.isdir(EMU_PINNED):
        for name in sorted(os.listdir(EMU_PINNED), reverse=True):
            cand = os.path.join(EMU_PINNED, name, "esp-emu")
            if os.path.isfile(cand) and os.access(cand, os.X_OK):
                return cand, name
    p = shutil.which("esp-emu")
    return (p, "system") if p else (None, None)


def emu_version(binary):
    try:
        out = subprocess.run([binary, "--version"], capture_output=True, text=True, timeout=20)
        m = re.search(r"(\d+\.\d+\.\d+)", out.stdout + out.stderr)
        return m.group(1) if m else "unknown"
    except Exception:
        return "unknown"


# ---------------------------------------------------------------- check
def cmd_check(args):
    path = args.board
    if not os.path.isfile(path):
        die(f"找不到 board：{path}")
    try:
        board = json.load(open(path, encoding="utf-8"))
    except json.JSONDecodeError as e:
        die(f"board.json 不是合法 JSON：{e}")

    if not isinstance(board, dict):
        die("板描述应为 JSON 对象")
    for key in ("parts", "devices"):
        if key in board and not isinstance(board[key], dict):
            die(f"{key} 应为对象")
    errors, warns = [], []
    if not board.get("parts"):
        errors.append("缺少 parts，或 parts 为空")

    pin_owner = {}
    for name, part in (board.get("parts") or {}).items():
        if not isinstance(part, dict) or not part.get("module"):
            errors.append(f"part {name}: 缺 module")
            continue
        if not str(part["module"]).endswith(".wasm"):
            warns.append(f"part {name}: module 不是 .wasm（{part['module']}）")
        pins = part.get("pins") or {}
        if not isinstance(pins, dict):
            errors.append(f"part {name}: pins 应为对象")
            continue
        if not pins:
            warns.append(f"part {name}: 没有声明 pins，可能接不上")
        for pin_name, gpio in pins.items():
            if type(gpio) is not int or not (0 <= gpio <= 63):
                errors.append(f"part {name}.{pin_name}: GPIO 编号非法 {gpio!r}")
                continue
            pin_owner.setdefault(gpio, []).append(f"{name}.{pin_name}")

    for gpio, owners in pin_owner.items():
        if len(owners) > 1:
            warns.append(f"GPIO{gpio} 被多个器件占用：{owners}（emu 可能在启动时直接报错）")

    seen_addr = {}
    for name, d in (board.get("devices") or {}).items():
        if not isinstance(d, dict):
            errors.append(f"device {name}: 配置应为对象")
            continue
        if d.get("type") == "regfile" and d.get("addr"):
            key = (d.get("i2c", 0), str(d["addr"]).lower())
            if key in seen_addr:
                errors.append(f"I2C {key[0]} 地址 {key[1]} 重复：{seen_addr[key]} / {name}")
            seen_addr[key] = name

    result = {
        "board": os.path.abspath(path),
        "ok": not errors,
        "errors": errors,
        "warnings": warns,
        "pins": {str(k): v for k, v in sorted(pin_owner.items())},
        "parts": sorted((board.get("parts") or {}).keys()),
        "devices": sorted((board.get("devices") or {}).keys()),
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["ok"] else 1


# ---------------------------------------------------------------- run
def cmd_run(args):
    binary, ver_dir = find_emu()
    if not binary:
        die("找不到 esp-emu：工程内 emu/ 未安装，PATH 里也没有")
    if not os.path.isfile(args.board):
        die(f"找不到 board：{args.board}")
    if not os.path.isfile(args.firmware):
        die(f"找不到固件：{args.firmware}")

    name = args.name or os.path.splitext(os.path.basename(args.firmware))[0]
    if args.timeout <= 0:
        die("timeout 必须为正整数")
    outdir = os.path.abspath(os.path.join(ROOT, "out", name))
    try:
        os.makedirs(outdir, exist_ok=False)
    except FileExistsError:
        die("运行目录已存在，请更换 --name，避免混用历史证据")
    with open(args.board, "rb") as board_file:
        snapshot = board_file.read()
    with open(os.path.join(outdir, "board.json"), "wb") as saved:
        saved.write(snapshot)
    with open(args.firmware, "rb") as firmware:
        digest = hashlib.sha256()
        for block in iter(lambda: firmware.read(1024 * 1024), b""):
            digest.update(block)
    events = os.path.join(outdir, "events.jsonl")
    log = os.path.join(outdir, "firmware.log")

    cmd = [binary, "--chip", args.chip, "--firmware", os.path.abspath(args.firmware),
           "--cosim-board", os.path.abspath(args.board),
           "--cosim-log", events, "--timeout", str(args.timeout)]

    t0 = time.time()
    steps = []
    completed = []
    try:
        if args.scenario:
            steps = scenarios.read_steps(args.scenario, args.board)
        exit_code, error, completed = scenarios.execute(cmd, log, args.timeout, steps)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        exit_code, error = 126, str(exc)
    dur = round(time.time() - t0, 2)

    meta = {
        "board": os.path.abspath(args.board),
        "firmware": os.path.abspath(args.firmware),
        "chip": args.chip,
        "emu": emu_version(binary),
        "emu_source": ver_dir,
        "duration_s": dur,
        "events_file": events,
        "firmware_log": log,
        "exit_code": exit_code,
        "error": error,
        "steps": steps,
        "completed": completed,
        "firmware_sha256": digest.hexdigest(),
        "board_sha256": hashlib.sha256(snapshot).hexdigest(),
        "events": _count_lines(events),
    }
    json.dump(meta, open(os.path.join(outdir, "meta.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=2)
    print(json.dumps(meta, ensure_ascii=False, indent=2))
    return 0 if exit_code == 0 and not error else 1


def _count_lines(p):
    if not os.path.isfile(p):
        return 0
    with open(p, encoding="utf-8", errors="ignore") as fh:
        return sum(1 for line in fh if line.strip())


# ---------------------------------------------------------------- 事件读取
def load_events(path, invalid=None):
    evs = []
    if os.path.isfile(path):
        with open(path, encoding="utf-8", errors="ignore") as fh:
            for line in fh:
                line = line.strip()
                if line:
                    try:
                        event = json.loads(line)
                        if not isinstance(event, dict) or not isinstance(event.get("msg"), dict) or not event["msg"]:
                            raise ValueError()
                        evs.append(event)
                    except ValueError:
                        if invalid is not None:
                            invalid.append(True)
    return evs


def kind_of(ev):
    msg = ev.get("msg") or {}
    return next(iter(msg), "?")


def body(ev):
    msg = ev.get("msg") or {}
    return next(iter(msg.values())) if msg else {}


def _hex(v):
    try:
        return f"0x{int(v):02X}"
    except (TypeError, ValueError):
        return str(v)


# ---------------------------------------------------------------- report
def cmd_report(args):
    run_dir = args.run_dir
    meta_path = os.path.join(run_dir, "meta.json")
    if not os.path.isfile(meta_path):
        die(f"{run_dir} 里没有 meta.json，先跑 run")
    meta = json.load(open(meta_path, encoding="utf-8"))
    invalid = []

    def evidence(filename, key):
        local = os.path.join(run_dir, filename)
        if "board_sha256" in meta or os.path.isfile(local):
            return local
        return meta.get(key) or local

    evs = load_events(evidence("events.jsonl", "events_file"), invalid)
    log_path = evidence("firmware.log", "firmware_log")
    try:
        with open(evidence("board.json", "board"), "rb") as saved:
            payload = saved.read()
        if "board_sha256" in meta and hashlib.sha256(payload).hexdigest() != meta["board_sha256"]:
            raise ValueError()
        board = json.loads(payload)
    except (OSError, ValueError):
        board = {}

    by_kind = {}
    for ev in evs:
        k = kind_of(ev)
        by_kind[k] = by_kind.get(k, 0) + 1

    checks = [_check_run(evs)]
    if meta.get("events", len(evs)) != len(evs):
        checks.append({"id": "run.count", "level": "unknown", "detail": "事件数与采集记录不一致"})
    try:
        checks += _check_evidence(meta, board, evs, invalid)
        checks.append(_check_contract(evs, board))
        checks += _check_i2c(evs, log_path)
        checks += _check_uart(evs)
    except (AttributeError, TypeError, ValueError, KeyError, OverflowError):
        checks.append({"id": "run.integrity", "level": "unknown", "detail": "事件字段异常，无法完整判定"})
    checks += _check_log(log_path, by_kind)
    checks.append(_check_gpio(by_kind))

    verdict = "pass"
    for c in checks:
        if c["level"] == "fail":
            verdict = "fail"
            break
    if verdict != "fail" and any(c["level"] == "unknown" for c in checks):
        verdict = "unknown"

    report = {
        "meta": {k: meta.get(k) for k in ("board", "firmware", "chip", "emu",
                                          "duration_s", "events_file",
                                          "firmware_log", "exit_code")},
        "totals": {"events": len(evs), "by_kind": dict(sorted(by_kind.items()))},
        "checks": checks,
        "verdict": verdict,
    }
    jp = os.path.join(run_dir, "report.json")
    json.dump(report, open(jp, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    mp = os.path.join(run_dir, "report.md")
    open(mp, "w", encoding="utf-8").write(_render_md(report))
    print(json.dumps({"report": jp, "markdown": mp, "verdict": verdict},
                     ensure_ascii=False, indent=2))
    return 0 if verdict == "pass" else 1


# ---- 单条检查 -------------------------------------------------------------
def _check_run(evs):
    if not evs:
        return {"id": "run.events", "level": "unknown",
                "detail": "事件流为空：仿真没跑起来，或器件一个都没接上"}
    return {"id": "run.events", "level": "pass", "detail": f"采集到 {len(evs)} 条事件"}


def _check_evidence(meta, board, evs, invalid):
    checks = []

    def add(key, level, detail):
        checks.append({"id": key, "level": level, "detail": detail})

    code = meta.get("exit_code")
    if code is None:
        add("run.exit", "unknown", "缺少模拟器退出码")
    elif code != 0 or meta.get("error"):
        add("run.exit", "fail", meta.get("error") or f"模拟器退出码 {code}")
    if meta.get("steps"):
        count = len(meta.get("completed", []))
        matched = meta.get("completed") == meta["steps"]
        add("scenario.output", "pass" if matched else "fail",
            f"按顺序观察到 {count}/{len(meta['steps'])} 个预期固件输出")
    if invalid:
        add("run.integrity", "unknown", f"事件流有 {len(invalid)} 条记录无法解析")
    parts = board.get("parts") if isinstance(board, dict) else None
    if not isinstance(parts, dict) or not parts:
        add("board.expected", "unknown", "无法确认本次运行的预期器件")
        parts = {}
    for event in evs:
        if kind_of(event) == "RegisterAck" and body(event).get("accepted") is False:
            add("part.accepted", "fail", f"{event.get('part')} 注册被拒绝，原因 {body(event).get('reject_reason') or '未提供'}")
    for name in parts:
        events = [e for e in evs if e.get("part") == name]
        registrations = [body(e) for e in events if kind_of(e) == "Register"]
        accepted = any(kind_of(e) == "RegisterAck" and body(e).get("accepted") is True for e in events)
        if not registrations or not accepted:
            add("part.loaded", "unknown", f"{name} 缺少完整的器件注册及接受记录")
            continue
        for registration in registrations:
            for claim in registration.get("claims", []):
                what = claim.get("what", {})
                if "I2c" in what:
                    addr = what["I2c"].get("addr")
                    requests = [body(e).get("op", {}).get("I2c", {}) for e in events if kind_of(e) == "BusRequest"]
                    if addr is None or not any(req.get("addr") == addr for req in requests):
                        add("part.activity", "unknown", f"{name} 缺少目标地址 {_hex(addr)} 的 I2C 请求")
                    elif not any(req.get("addr") == addr and (req.get("read_len") or req.get("write")) for req in requests):
                        add("part.activity", "unknown", f"{name} 仅探测地址，缺少 I2C 读写")
                if "Uart" in what and not any(kind_of(e) == "UartTx" and body(e).get("data") for e in events):
                    add("part.activity", "unknown", f"{name} 缺少 UART 发送数据")
                if "Spi" in what:
                    add("part.activity", "unknown", f"{name} 尚无 SPI 专项判定")
    return checks


def _claims_of(evs):
    """器件在 Register 里声明的契约：总线地址、引脚。"""
    out = []
    for ev in evs:
        if kind_of(ev) != "Register":
            continue
        b = body(ev)
        for cl in (b.get("claims") or []):
            out.append({"part": b.get("name") or ev.get("part"),
                        "proto": b.get("proto_version"),
                        "what": cl.get("what")})
    return out


def _check_contract(evs, board):
    claims = _claims_of(evs)
    if not claims:
        return {"id": "part.claims", "level": "unknown",
                "detail": "事件里没有 Register，拿不到器件声明，无法确认器件挂到了哪条总线"}
    notes = []
    for cl in claims:
        what = cl.get("what") or {}
        for bus, spec in what.items():
            if not isinstance(spec, dict):
                continue
            bits = []
            if "addr" in spec:
                bits.append(f"地址 {_hex(spec['addr'])}")
            if "scl_pin" in spec:
                bits.append(f"SCL=GPIO{spec['scl_pin']}")
            if "sda_pin" in spec:
                bits.append(f"SDA=GPIO{spec['sda_pin']}")
            notes.append(f"{cl['part']} 在 {bus} 上应答 " + "、".join(bits))
    return {"id": "part.claims", "level": "pass",
            "detail": "；".join(notes) or "器件已注册，但未声明总线", "data": {"claims": claims}}


ERR_PAT = re.compile(r"(ESP_ERR_[A-Z_]+|err=|NACK)", re.I)
# 这些行是模拟器基础设施在说话，不是固件报错
INFRA_PAT = re.compile(r"(TUNSETIFF|TAP auto-probe|cli::run|cosim::|\[WARN|\[INFO|\[ERROR\s+cosim)", re.I)
# 只有这两类才说明"器件没被问到"；"drives no pin" 是 I2C 器件的正常描述
WIRING_PAT = re.compile(r"never put an I2C bus on GPIO \d+|was never asked", re.I)


def _app_errors(lines):
    out = []
    for ln in lines:
        if INFRA_PAT.search(ln):
            continue
        if ERR_PAT.search(ln):
            out.append(ln.strip())
    return out


def _check_log(log_path, by_kind):
    """固件日志 + emu 接线警告 —— 这是最硬的一条：emu 自己会说话。"""
    if not os.path.isfile(log_path):
        return [{"id": "firmware.log", "level": "unknown",
                 "detail": "找不到固件日志，无法判定固件运行状况"}]
    lines = open(log_path, encoding="utf-8", errors="ignore").read().splitlines()
    errs = _app_errors(lines)
    warns = [ln.strip() for ln in lines if WIRING_PAT.search(ln)]

    checks = []
    if warns:
        checks.append({"id": "wiring.never_used", "level": "fail",
                       "detail": "emu 报告器件没被问到：" + " | ".join(dict.fromkeys(warns))[:400]})
    else:
        checks.append({"id": "wiring.never_used", "level": "pass",
                       "detail": "没有接线类警告"})

    uniq = list(dict.fromkeys(errs))
    if uniq:
        checks.append({"id": "firmware.errors", "level": "fail",
                       "detail": f"固件日志出现 {len(errs)} 行错误，样例：" + " | ".join(uniq[:3])[:400]})
    else:
        checks.append({"id": "firmware.errors", "level": "pass",
                       "detail": "固件日志没有错误行"})
    return checks



def _check_i2c(evs, log_path=None):
    reqs, replies = [], {}

    def transaction_key(event, message):
        return event.get("part"), message.get("correlation_id")

    for ev in evs:
        k = kind_of(ev)
        if k == "BusRequest":
            b = body(ev)
            i2c = (b.get("op") or {}).get("I2c")
            if i2c:
                reqs.append((ev, transaction_key(ev, b), i2c))
        elif k == "BusReply":
            b = body(ev)
            replies[transaction_key(ev, b)] = b

    if not reqs:
        log_txt = ""
        if log_path and os.path.isfile(log_path):
            log_txt = open(log_path, encoding="utf-8", errors="ignore").read()
        if _app_errors(log_txt.splitlines()):
            return [{"id": "i2c.transactions", "level": "fail",
                     "detail": "固件报了总线错误，但一条 I2C 事务都没产生：总线没通"}]
        return [{"id": "i2c.transactions", "level": "warn",
                 "detail": "没有 I2C 事务，跳过 I2C 判定（纯 GPIO/UART 固件可忽略）"}]

    addrs = sorted({_hex(i2c.get("addr")) for _, _, i2c in reqs})
    keys = {key for _, key, _ in reqs}
    replies = {key: reply for key, reply in replies.items() if key in keys and key[1] is not None}
    missing = [key[1] for _, key, _ in reqs if key not in replies]
    nack = [key[1] for key, b in replies.items() if b.get("ack") is not True]
    reads = [i2c for _, _, i2c in reqs if i2c.get("read_len")]
    writes = [i2c for _, _, i2c in reqs if i2c.get("write")]
    ts = [ev["t_ns"] for ev, _, _ in reqs if ev.get("t_ns") is not None]
    gap_ms, jitter_ms = None, None
    if len(ts) >= 3:
        gaps = [(ts[i + 1] - ts[i]) / 1e6 for i in range(len(ts) - 1)]
        gaps = [g for g in gaps if g > 0]
        if gaps:
            gap_ms = round(statistics.median(gaps), 3)
            jitter_ms = round(statistics.pstdev(gaps), 3) if len(gaps) > 1 else 0.0

    checks = [{
        "id": "i2c.transactions", "level": "pass",
        "detail": (f"I2C 事务 {len(reqs)} 条 / 应答 {len(replies)} 条，"
                   f"地址 {', '.join(addrs)}，读 {len(reads)} 次 / 写 {len(writes)} 次，"
                   f"间隔中位数 {gap_ms} ms"),
        "data": {"requests": len(reqs), "replies": len(replies), "addrs": addrs,
                 "reads": len(reads), "writes": len(writes),
                 "median_gap_ms": gap_ms, "jitter_ms": jitter_ms},
    }]

    if len(keys) < len(reqs):
        checks.append({"id": "i2c.correlation", "level": "unknown",
                       "detail": "同一器件的事务编号重复，无法唯一配对应答"})
    if missing:
        checks.append({"id": "i2c.no_reply", "level": "fail",
                       "detail": f"{len(missing)} 条事务没有任何应答（correlation_id {missing[:5]}）："
                                 f"从机地址不匹配 / 引脚接错 / 器件未加载"})
    else:
        checks.append({"id": "i2c.no_reply", "level": "pass",
                       "detail": f"全部 {len(reqs)} 条事务均有应答"})

    if missing and not nack:
        checks.append({"id": "i2c.ack", "level": "unknown", "detail": "应答不完整，无法确认全部 ACK"})
    else:
        checks.append({"id": "i2c.ack", "level": ("fail" if nack else "pass"),
                   "detail": (f"{len(nack)} 条事务被 NACK（correlation_id {nack[:5]}）" if nack
                              else "全部事务 ACK 通过")})

    if reads:
        lens = sorted({r.get("read_len") for r in reads})
        checks.append({"id": "i2c.read_len", "level": "pass",
                       "detail": f"读取长度分布 {lens}，共 {len(reads)} 次读事务"})
    if writes:
        first_bytes = sorted({_hex((w.get("write") or [None])[0]) for w in writes
                              if w.get("write")})
        checks.append({"id": "i2c.write_pattern", "level": "pass",
                       "detail": f"写事务首字节（寄存器指针）集：{', '.join(first_bytes)}"})
    return checks


def crc16_modbus(data):
    crc = 0xFFFF
    for b in data:
        crc ^= b
        for _ in range(8):
            if crc & 1:
                crc = (crc >> 1) ^ 0xA001
            else:
                crc >>= 1
    return crc & 0xFFFF


def _split_frames(evs, gap_ns=2_000_000):
    """按时间间隔切帧：间隔 > 2ms 视为新帧。"""
    frames, cur, last_t = [], [], None
    for ev in evs:
        b = body(ev)
        data = b.get("data") or []
        t = ev.get("t_ns")
        if last_t is not None and t is not None and (t - last_t) > gap_ns and cur:
            frames.append(cur)
            cur = []
        cur.extend(data)
        last_t = t if t is not None else last_t
    if cur:
        frames.append(cur)
    return frames


def _check_uart(evs):
    tx = [ev for ev in evs if kind_of(ev) == "UartTx"]
    if not tx:
        return [{"id": "uart.frames", "level": "warn", "detail": "没有串口发送事件，跳过 UART 判定"}]

    raw = []
    for ev in tx:
        raw.extend(body(ev).get("data") or [])
    frames = _split_frames(tx)
    ts = [ev["t_ns"] for ev in tx if ev.get("t_ns") is not None]
    gaps = [round((ts[i + 1] - ts[i]) / 1e6, 3) for i in range(len(ts) - 1)] if len(ts) > 1 else []

    checks = [{
        "id": "uart.frames", "level": "pass",
        "detail": (f"串口发送 {len(raw)} 字节 / {len(tx)} 次写入，按时间切出 {len(frames)} 帧，"
                   f"帧长 {sorted({len(f) for f in frames})}"),
        "data": {"bytes": len(raw), "writes": len(tx), "frames": len(frames),
                 "frame_lens": sorted({len(f) for f in frames}),
                 "max_gap_ms": max(gaps) if gaps else None},
    }]

    checks.append(_detect_and_verify(frames, raw))

    # 波特率：事件按段批量上报时算不出来，如实标 unknown
    baud = None
    if len(ts) >= 3 and all(len(body(event).get("data", [])) == 1 for event in tx):
        pos = sorted({ts[i + 1] - ts[i] for i in range(len(ts) - 1)} - {0})
        if pos:
            baud = int(round(1e9 * 10 / pos[0]))
    checks.append({
        "id": "uart.baud", "level": ("pass" if baud else "unknown"),
        "detail": (f"按字节间隔估算波特率 ≈ {baud}（8N1，估算值）" if baud
                   else "事件按段批量上报（一次写含多字节），无法推算波特率，本轮只判定帧结构与校验"),
        "data": {"baud_est": baud},
    })
    return checks


def _mhz19_ok(frame):
    """MH-Z19：9 字节定长，校验和 = (0xFF - Σ(byte1..7) + 1) & 0xFF"""
    if len(frame) != 9:
        return False
    s = sum(frame[1:8]) & 0xFF
    return ((0xFF - s) + 1) & 0xFF == frame[8]


def _detect_and_verify(frames, raw):
    """不预设协议：先用候选校验器验，全部通过才认；都不通过才算失败。"""
    tried = []

    if raw and len(raw) % 9 == 0:
        cand = [raw[i:i + 9] for i in range(0, len(raw), 9)]
        ok = sum(1 for f in cand if _mhz19_ok(f))
        tried.append(f"MH-Z19 校验和 {ok}/{len(cand)}")
        if ok == len(cand):
            return {"id": "frame.protocol", "level": "pass",
                    "detail": f"识别为 MH-Z19：{len(cand)} 帧 × 9 字节，校验和全部通过",
                    "data": {"protocol": "mhz19", "frames": len(cand)}}

    ok = bad = 0
    bad_sample = []
    for f in frames:
        if len(f) < 4:
            continue
        if crc16_modbus(bytes(f[:-2])) == (f[-2] | (f[-1] << 8)):
            ok += 1
        else:
            bad += 1
            if len(bad_sample) < 2:
                bad_sample.append(" ".join(f"{b:02X}" for b in f[:10]))
    tried.append(f"Modbus CRC16 {ok}/{ok + bad}")
    if ok and bad == 0:
        return {"id": "frame.protocol", "level": "pass",
                "detail": f"识别为 Modbus RTU：{ok} 帧 CRC16 全部通过",
                "data": {"protocol": "modbus_rtu", "frames": ok}}

    return {"id": "frame.protocol", "level": "fail",
            "detail": "帧校验未通过（试过：" + "；".join(tried) + "）"
                      + (f"，样例 {bad_sample}" if bad_sample else ""),
            "data": {"tried": tried}}


def _check_gpio(by_kind):
    lvl, drv = by_kind.get("GpioLevel", 0), by_kind.get("GpioDrive", 0)
    if lvl == 0 and drv == 0:
        return {"id": "gpio.activity", "level": "warn",
                "detail": "没有任何 GPIO 跳变（纯总线器件可忽略）"}
    return {"id": "gpio.activity", "level": "pass",
            "detail": f"芯片驱动引脚 {lvl} 次跳变，器件驱动引脚 {drv} 次"}


def _render_md(r):
    m = r["meta"]
    lines = ["# 仿真判定报告", "",
             f"- 板描述：`{m['board']}`",
             f"- 固件：`{m['firmware']}`",
             f"- 芯片：{m['chip']}　emu：{m['emu']}",
             f"- 仿真时长：{m['duration_s']} s　退出码：{m['exit_code']}",
             f"- 事件总数：{r['totals']['events']}",
             "", f"## 结论：**{r['verdict'].upper()}**", "",
             "| 检查项 | 结果 | 说明 |", "|---|---|---|"]
    for c in r["checks"]:
        lines.append(f"| `{c['id']}` | {c['level']} | {c['detail']} |")
    if r["totals"]["by_kind"]:
        lines += ["", "## 事件分布", "", "| 类型 | 条数 |", "|---|---|"]
        for k, v in r["totals"]["by_kind"].items():
            lines.append(f"| {k} | {v} |")
    lines += ["", "## 边界说明", "",
              "- 事件粒度：**事务 / 字节**，不是「位」。",
              "- 事务内的位级时序（SCL 频率、ACK 时刻、setup/hold）在事件流中不可得，"
              "本报告只判定**协议序列**（地址 / 命令 / 读长 / ACK / 轮询节奏 / 数据内容）。",
              "- 实测 BusReply 的 `t_ns` 与对应 BusRequest 相同，因此单次事务往返延迟不可测。"]
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------- shapes
def cmd_shapes(args):
    evs = load_events(args.events)
    shapes, counts = {}, {}
    for ev in evs:
        k = kind_of(ev)
        b = body(ev)
        keys = ",".join(sorted(b.keys())) if isinstance(b, dict) else type(b).__name__
        sig = f"{k}({keys})"
        shapes.setdefault(sig, ev)
        counts[sig] = counts.get(sig, 0) + 1
    print(json.dumps({"counts": counts, "samples": shapes}, ensure_ascii=False, indent=2)[:7000])
    return 0


def main():
    ap = argparse.ArgumentParser(prog="sensorsim", description="传感器仿真测试台 v0.3")
    sub = ap.add_subparsers(dest="cmd", required=True)

    c = sub.add_parser("check", help="校验 board.json")
    c.add_argument("--board", required=True)
    c.set_defaults(func=cmd_check)

    r = sub.add_parser("run", help="跑一次仿真")
    r.add_argument("--board", required=True)
    r.add_argument("--firmware", required=True)
    r.add_argument("--chip", required=True)
    r.add_argument("--timeout", type=int, default=20)
    r.add_argument("--name", default=None)
    r.add_argument("--scenario", help="按顺序注入器件输入并检查固件输出")
    r.set_defaults(func=cmd_run)

    p = sub.add_parser("report", help="事件流 -> 报告")
    p.add_argument("run_dir")
    p.set_defaults(func=cmd_report)

    s = sub.add_parser("shapes", help="打印事件结构")
    s.add_argument("events")
    s.set_defaults(func=cmd_shapes)

    v = sub.add_parser("verify", help="运行示例回归或自定义固件验证")
    v.add_argument("--board")
    v.add_argument("--firmware")
    v.add_argument("--chip", default="esp32c3")
    v.add_argument("--scenario")
    v.add_argument("--wrong-sda", type=int, help="为单个 I2C 器件生成 SDA 错线对照")
    v.add_argument("--output", default="out", help="相对当前工作目录的输出根目录")
    v.add_argument("--timeout", type=int, default=8)
    v.set_defaults(func=verify)

    args = ap.parse_args()
    sys.exit(args.func(args))


if __name__ == "__main__":
    main()
