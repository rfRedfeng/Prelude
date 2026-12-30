"""Desktop control for one user-approved TCP or TLS target."""

import asyncio
import os
import tkinter as tk
from threading import Thread
from tkinter import ttk

from forward import Forward, PORT, endpoint


def build(root):
    root.title("EDA-Cosim  ·  MQTT TCP 转接")
    root.resizable(True, False)
    paper, ink, muted = "#f4f6f9", "#13263e", "#4b6079"
    blue, green, amber, red = "#125cbe", "#007254", "#965200", "#a22f25"
    font = "Microsoft YaHei UI" if os.name == "nt" else "sans-serif"
    mono = "Consolas" if os.name == "nt" else "monospace"
    root.configure(bg=paper)
    root.option_add("*Font", (font, 10))
    style = ttk.Style(root)
    style.configure("TButton", font=(font, 10), padding=(8, 5))
    style.configure("Code.TCheckbutton", font=(font, 9), background="white")
    root.columnconfigure(0, weight=1)
    frame = tk.Frame(root, bg=paper, padx=22, pady=18)
    frame.grid(sticky="ew")
    frame.columnconfigure(0, weight=1)

    def label(parent, text, color=ink, size=10, bold=False):
        return tk.Label(parent, text=text, fg=color, bg=parent.cget("bg"),
                        font=(font, size, "bold" if bold else "normal"), anchor="w")

    label(frame, "MQTT TCP 转接", size=17, bold=True).grid(row=0, column=0, sticky="w")
    badge = label(frame, "已停止", muted, bold=True)
    badge.grid(row=0, column=1, sticky="e")
    label(frame, "仅用于已有 MQTT 服务器。WS / WSS 地址可以在 EDA 面板中直接连接。", muted).grid(
        row=1, column=0, columnspan=2, sticky="w", pady=(4, 18))
    label(frame, "服务器地址", bold=True).grid(row=2, column=0, sticky="w")
    target = tk.StringVar(root)
    address = ttk.Entry(frame, textvariable=target, font=(mono, 11), width=45)
    address.grid(row=3, column=0, sticky="ew", pady=5, ipady=5)
    guidance = label(frame, "", size=9)
    guidance.grid(row=4, column=0, columnspan=2, sticky="w")
    label(frame, "用户名和密码只填在 EDA 面板中。确认启动后，等插件配对成功才连接目标。", muted, 9).grid(
        row=5, column=0, columnspan=2, sticky="w", pady=(2, 12))

    card = tk.Frame(frame, bg="white", padx=14, pady=12)
    card.grid(row=6, column=0, columnspan=2, sticky="ew")
    card.columnconfigure(0, weight=1)
    label(card, "本机 TCP 转接码", bold=True).grid(row=0, column=0, sticky="w")
    show = tk.BooleanVar(root)
    code = tk.StringVar(root)
    key = tk.Entry(card, textvariable=code, state="readonly", font=(mono, 12), width=34,
                   bd=0, fg=blue, readonlybackground="white", show="*")
    key.grid(row=1, column=0, sticky="ew", pady=8)
    reveal = ttk.Checkbutton(card, text="显示转接码", variable=show, style="Code.TCheckbutton",
                             command=lambda: key.configure(show="" if show.get() else "*"))
    reveal.grid(row=0, column=1, sticky="e")
    label(card, "在 EDA 的「连接与串口」粘贴相同地址和转接码，核对并授权后保存。", muted, 9).grid(
        row=2, column=0, columnspan=2, sticky="w", pady=(2, 8))
    totals = label(card, "", ink, bold=True)
    totals.grid(row=3, column=0, columnspan=2, sticky="w")
    note = label(frame, "", muted, 9)
    note.grid(row=7, column=0, columnspan=2, sticky="w", pady=(10, 5))
    label(frame, f"仅监听本机端口 {PORT}  ·  转接码配对后失效", muted, 9).grid(
        row=8, column=0, sticky="w")

    bridge = worker = None
    failure = ""
    closing = False

    def validate(*_):
        url = target.get()
        valid = False
        if not url:
            message, color = "请填写 mqtt://主机:端口 或 mqtts://主机:端口，无需路径。", muted
        elif url.lower().startswith(("ws:", "wss:")):
            message, color = "请直接把 WebSocket 地址填入 EDA 面板，无需启动转接。", blue
        else:
            try:
                _, port, secure = endpoint(url)
            except ValueError:
                message, color = "请检查协议、主机和端口。明文仅限本机和局域网私有 IPv4。", red
            else:
                valid = True
                message, color = (f"TLS  ·  端口 {port}  ·  验证服务器证书", green) if secure else (
                    f"TCP  ·  端口 {port}  ·  账号、密码和消息将明文传输，仅在可信网络中使用。", amber)
        guidance.configure(text=message, fg=color)
        copy_target.configure(state="normal" if valid else "disabled")
        if not worker:
            toggle.configure(state="normal" if valid else "disabled")
            note.configure(text="请确认服务器地址后启动转接。", fg=muted)

    def copy(value, title):
        if not value:
            return
        try:
            root.clipboard_clear()
            root.clipboard_append(value)
        except tk.TclError:
            note.configure(text="剪贴板不可用，请手动复制。", fg=red)
        else:
            note.configure(text=f"{title}已复制到系统剪贴板。", fg=blue)

    def display_code(value):
        if code.get() != value:
            code.set(value)
        if not value and show.get():
            show.set(False)
            key.configure(show="*")
        state = "normal" if value else "disabled"
        copy_code.configure(state=state)
        reveal.configure(state=state)

    def run(service):
        nonlocal failure
        try:
            asyncio.run(service.run())
        except OSError:
            failure = f"无法启动，请检查本机端口 {PORT} 是否被占用。"
        except Exception:
            failure = "转接程序异常退出，请检查 Python 和 websockets 版本。"

    def stop():
        bridge.stop.set()
        display_code("")
        toggle.configure(state="disabled")
        badge.configure(text="正在停止", fg=muted)

    def start_stop():
        nonlocal bridge, worker, failure
        if worker:
            stop()
            return
        try:
            bridge = Forward(target.get())
        except ValueError:
            validate()
            return
        failure = ""
        address.configure(state="readonly")
        toggle.configure(text="停止转接")
        badge.configure(text="正在启动", fg=blue)
        note.configure(text="等待本机 EDA 插件配对。", fg=muted)
        worker = Thread(target=run, args=(bridge,))
        worker.start()

    def shutdown():
        nonlocal closing
        closing = True
        if worker:
            stop()

    def tick():
        nonlocal worker
        if worker:
            active = worker.is_alive()
            display_code(bridge.code if active and not bridge.stop.is_set() else "")
            totals.configure(text=f"EDA → 服务器     {bridge.sent:,} B          服务器 → EDA     {bridge.received:,} B")
            if not active:
                worker = None
                address.configure(state="normal")
                toggle.configure(text="确认并启动转接")
                badge.configure(text="已停止", fg=muted)
                validate()
                error = failure or (bridge.status if "失败" in bridge.status or "断开" in bridge.status else "")
                note.configure(text=error or "转接已结束。再次使用时请重新启动并复制新转接码。", fg=red if error else muted)
            elif bridge.stop.is_set():
                badge.configure(text="正在停止", fg=muted)
            else:
                connected = bridge.status.startswith("已接通")
                phase = "等待配对" if bridge.code else "正在连接"
                badge.configure(text="已接通" if connected else phase, fg=green if connected else blue)
                if not bridge.code:
                    note.configure(text=bridge.status, fg=green if connected else muted)
        if closing and not worker:
            root.destroy()
        else:
            root.after(120, tick)

    copy_target = ttk.Button(frame, text="复制地址", command=lambda: copy(target.get(), "地址"))
    copy_target.grid(row=3, column=1, padx=(10, 0), sticky="ew")
    copy_code = ttk.Button(card, text="复制转接码", command=lambda: copy(bridge.code, "转接码"))
    copy_code.grid(row=1, column=1, padx=(10, 0), sticky="e")
    toggle = ttk.Button(frame, text="确认并启动转接", command=start_stop)
    toggle.grid(row=8, column=1, padx=(10, 0), sticky="ew")
    totals.configure(text="EDA → 服务器     0 B          服务器 → EDA     0 B")
    display_code("")
    target.trace_add("write", validate)
    validate()
    root.protocol("WM_DELETE_WINDOW", shutdown)
    root.update_idletasks()
    root.minsize(root.winfo_reqwidth(), root.winfo_reqheight())
    address.focus_set()
    tick()


def launch():
    root = tk.Tk()
    build(root)
    root.mainloop()


if __name__ == "__main__":
    launch()
