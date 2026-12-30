"""Tk interface. Only an explicit click on Start can open a serial port."""

import asyncio
import os
from threading import Thread
import tkinter as tk
from tkinter import ttk

from serial.tools import list_ports

from bridge import BAUDS, PORT, URL, Bridge


def launch(default_baud):
    root = tk.Tk()
    root.title("EDA-Cosim  ·  本机串口桥")
    root.resizable(True, False)
    root.configure(bg="#f4f6f9")
    ink, muted, blue = "#13263e", "#4b6079", "#125cbe"
    font = "Microsoft YaHei UI" if os.name == "nt" else "sans-serif"
    mono = "Consolas" if os.name == "nt" else "monospace"
    root.option_add("*Font", (font, 10))
    style = ttk.Style(root)
    style.configure("TButton", font=(font, 10), padding=(8, 5))
    style.configure("TCombobox", padding=5)
    root.columnconfigure(0, weight=1)
    frame = tk.Frame(root, bg="#f4f6f9", padx=24, pady=22)
    frame.grid(sticky="ew")
    frame.columnconfigure(0, weight=1)

    def label(parent, text, color=ink, size=10, bold=False):
        return tk.Label(parent, text=text, fg=color, bg=parent.cget("bg"),
                        font=(font, size, "bold" if bold else "normal"), anchor="w")

    label(frame, "本机串口桥", size=17, bold=True).grid(row=0, column=0, sticky="w")
    badge = label(frame, "已停止", muted, bold=True)
    badge.grid(row=0, column=1, columnspan=2, sticky="e")
    label(frame, "这里选虚拟串口对的 A 端。串口助手打开配对的 B 端。", muted).grid(
        row=1, column=0, columnspan=3, sticky="w", pady=(4, 18))
    label(frame, "桥接端口").grid(row=2, column=0, sticky="w")
    label(frame, "波特率  ·  8N1").grid(row=2, column=1, sticky="w", padx=12)
    ports = ttk.Combobox(frame, state="readonly", width=24)
    ports.grid(row=3, column=0, sticky="ew", pady=5)
    rates = ttk.Combobox(frame, values=BAUDS, state="readonly", width=12)
    rates.set(str(default_baud))
    rates.grid(row=3, column=1, padx=12, sticky="ew")

    card = tk.Frame(frame, bg="white", padx=16, pady=14)
    card.grid(row=4, column=0, columnspan=3, sticky="ew", pady=(12, 14))
    card.columnconfigure(0, weight=1)
    help_text = label(card, "启动后，将本次连接码填入 EDA 串口面板。", muted)
    help_text.grid(row=0, column=0, columnspan=2, sticky="ew")
    code = tk.StringVar(value="")
    entry = tk.Entry(card, textvariable=code, state="readonly", font=(mono, 13),
                     width=34, bd=0, fg=blue, readonlybackground="white")
    entry.grid(row=1, column=0, sticky="ew", pady=10)
    totals = label(card, "EDA → 串口     0 B          串口 → EDA     0 B", ink, bold=True)
    totals.grid(row=2, column=0, columnspan=2, sticky="ew")
    label(frame, URL, muted, 9).grid(row=5, column=0, columnspan=2, sticky="w")
    note = label(frame, "仅本机可连接。断开后需再次启动。", muted, 9)
    note.grid(row=6, column=0, columnspan=3, sticky="w", pady=(10, 0))

    bridge = worker = None
    closing = False
    pty_option = "新建临时伪串口"

    def refresh():
        values = [item.device for item in sorted(list_ports.comports())]
        if os.name == "posix":
            values.insert(0, pty_option)
        ports.configure(values=values)
        if ports.get() not in values:
            ports.set("")
        note.configure(text="请明确选择已有虚拟串口，不要选择实际外设。" if values
                       else "未发现串口，请先准备虚拟串口对，再点击刷新。")
        toggle.configure(state="normal" if ports.get() else "disabled")

    def copy():
        if code.get():
            root.clipboard_clear()
            root.clipboard_append(code.get())
            note.configure(text="已复制连接码。仅用于本次本机连接。")

    def run(instance):
        try:
            asyncio.run(instance.run())
        except (OSError, ValueError):
            instance.failure = f"启动失败，请确认串口及本机端口 {PORT} 未被占用。"

    def lock(active):
        state = "disabled" if active else "readonly"
        ports.configure(state=state)
        rates.configure(state=state)
        rescan.configure(state="disabled" if active else "normal")
        toggle.configure(text="停止" if active else "启动", state="normal")

    def start_stop():
        nonlocal bridge, worker
        if worker:
            bridge.stop.set()
            toggle.configure(state="disabled")
            return
        if not ports.get():
            return
        lock(True)
        name = None if ports.get() == pty_option else ports.get()
        bridge = Bridge(name, int(rates.get()))
        worker = Thread(target=run, args=(bridge,))
        worker.start()
        note.configure(text="仅本机可连接。断开后需再次启动。")

    def shutdown():
        nonlocal closing
        closing = True
        if worker:
            bridge.stop.set()
            toggle.configure(state="disabled")

    def tick():
        nonlocal worker
        if worker:
            active = worker.is_alive()
            code.set(bridge.code)
            copy_button.configure(state="normal" if bridge.code else "disabled")
            totals.configure(text=f"EDA → 串口     {bridge.to_serial:,} B          串口 → EDA     {bridge.to_eda:,} B")
            label_text = "请将连接码填入 EDA" if bridge.code else "一次连接只使用一个连接码"
            help_text.configure(text=f"{bridge.name or '…'}    ·    {label_text}")
            badge.configure(text=bridge.status if active else "已停止", fg=blue if active else muted)
            if not active:
                note.configure(text=bridge.failure or bridge.status, fg="#a22f25" if bridge.failure else muted)
                worker = None
                lock(False)
        if closing and not worker:
            root.destroy()
        else:
            root.after(120, tick)

    toggle = ttk.Button(frame, text="启动", command=start_stop)
    toggle.grid(row=5, column=2, sticky="ew")
    rescan = ttk.Button(frame, text="刷新", command=refresh)
    rescan.grid(row=3, column=2, sticky="ew")
    copy_button = ttk.Button(card, text="复制", command=copy, state="disabled")
    copy_button.grid(row=1, column=1, padx=(10, 0))
    ports.bind("<<ComboboxSelected>>", lambda _: toggle.configure(state="normal"))
    root.protocol("WM_DELETE_WINDOW", shutdown)
    refresh()
    root.update_idletasks()
    root.minsize(root.winfo_reqwidth(), root.winfo_reqheight())
    tick()
    root.mainloop()
