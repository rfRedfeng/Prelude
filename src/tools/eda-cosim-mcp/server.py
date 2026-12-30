"""Optional stdio MCP bridge to the installed Prelude extension (protocol v2)."""
import asyncio
import json
import os
from pathlib import Path
import stat
import sys
import uuid

# Re-export the original API for CLI users and the acceptance runner.
from contracts import (
    BOOL, CHOICE, DEVICE, FRAME, SESSION, TEXT, THERMAL_PROMPT, TOOLS,
    ToolError, catalog, encode, obj, require, thermal_prompt, validate,
)

EXTENSION = "2e5226685b954c85b44a0765bcf6c44b"
PROTOCOL = "2025-06-18"
PROTOCOL_VERSION = 2
VERSION = "1.0.0"
INFO = {"name": "eda-cosim", "version": VERSION}
CHUNK = 128 * 1024
MAX_IMAGE = 4 * 1024 * 1024
# Never interpolate caller data in code. The host provides __CLI__.args.
CODE = """return await new Promise(resolve=>{
 const q=__CLI__.args;
 const finish=r=>{task.cancel();clearTimeout(timer);resolve(r)};
 const task=eda.sys_MessageBus.subscribe('prelude-reply-v2',r=>{
   if(r && r.id===q.id) finish(r);
 });
 const timer=setTimeout(()=>finish({id:q.id,ok:false,code:'timeout',error:'插件应答超时，请先检查状态，勿重复提交'}),115000);
 try {
   Promise.resolve(eda.sys_MessageBus.publish('prelude-request-v2',q))
     .catch(()=>finish({id:q.id,ok:false,error:'消息发布失败'}));
 } catch(e) {finish({id:q.id,ok:false,error:'消息发布失败'});}
});"""
CODE_V1_PROBE = """return await new Promise(resolve=>{
 const q=__CLI__.args;
 const finish=r=>{task.cancel();clearTimeout(timer);resolve(r)};
 const task=eda.sys_MessageBus.subscribe('prelude-reply-v1',r=>{
   if(r && r.id===q.id) finish(r);
 });
 const timer=setTimeout(()=>finish({id:q.id,ok:false,code:'timeout',error:'未检测到旧版协议响应'}),2500);
 try {
   Promise.resolve(eda.sys_MessageBus.publish('prelude-request-v1',q))
     .catch(()=>finish({id:q.id,ok:false,error:'消息发布失败'}));
 } catch(e) {finish({id:q.id,ok:false,error:'消息发布失败'});}
});"""


def image(filename):
    path = Path(filename)
    require(path.suffix.lower() in (".bin", ".hex") and not filename.replace("\\", "/").startswith("//"),
            "请指定本机 .bin 或 .hex 文件")
    require(1 <= len(path.stem) <= 220 and not any(ord(c) < 32 or c in "\\:" for c in path.name),
            "固件名称含不支持的字符或过长")
    try:
        require(not path.is_symlink() and path.is_file(), "仅支持本机普通 .bin 或 .hex 文件")
        # The extension parses Intel HEX for the selected controller. Offsets
        # and size always refer to the original file bytes, including CRLF.
        with path.open("rb") as stream:
            info = os.fstat(stream.fileno())
            require(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= MAX_IMAGE, "固件须为 1 字节至 4 MiB")
            data = stream.read(MAX_IMAGE + 1)
            require(len(data) == info.st_size, "固件在读取期间发生变化")
            return path.name, data
    except (OSError, ValueError):
        raise ToolError("本地 .bin 或 .hex 文件读取失败") from None


class Client:
    """One sequential, lazy connection to the official EDA stdio host."""
    def __init__(self, origin=None):
        self.host = None
        self.seq = 0
        self.lock = asyncio.Lock()
        self.origin = origin or os.getenv("PRELUDE_ORIGIN", "mcp")

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        await self.close()

    async def close(self):
        host, self.host = self.host, None
        if host is None:
            return
        host.stdin.close()
        try:
            await asyncio.wait_for(host.wait(), 2)
        except asyncio.TimeoutError:
            if host.returncode is None:
                host.kill()
            await host.wait()

    async def _rpc(self, method, params, notify=False):
        self.seq += 1
        req = {"jsonrpc": "2.0", "method": method, "params": params}
        if not notify:
            req["id"] = self.seq
        self.host.stdin.write((encode(req) + "\n").encode())
        await self.host.stdin.drain()
        if notify:
            return
        while True:
            line = await self.host.stdout.readline()
            require(line, "嘉立创 MCP 连接已关闭，请检查客户端与窗口")
            if not line.lstrip().startswith(b"{"):
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if not isinstance(msg, dict) or msg.get("id") != self.seq:
                continue
            require("result" in msg and "error" not in msg, "嘉立创 MCP 请求失败")
            return msg["result"]

    async def _host_call(self, path, args):
        if self.host is None:
            default = "D:/Program Files/lceda-pro" if os.name == "nt" else "/mnt/d/Program Files/lceda-pro"
            exe = Path(os.getenv("LCEDA_PRO_EXE", default + "/lceda-pro.exe")).absolute()
            self.host = await asyncio.create_subprocess_exec(
                str(exe), "--mcp", "stdio", cwd=str(exe.parent),
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL, limit=16 * 1024 * 1024)
            await self._rpc("initialize", {"protocolVersion": PROTOCOL, "capabilities": {}, "clientInfo": INFO})
            await self._rpc("notifications/initialized", {}, notify=True)
        result = await self._rpc("tools/call", {"name": "lceda-pro.call", "arguments": {"path": path, "input": args}})
        require(isinstance(result, dict) and not result.get("isError"), "嘉立创 MCP 执行失败，请检查窗口与插件")
        out = result.get("structuredContent") or json.loads(result["content"][0]["text"])
        require(isinstance(out, dict) and out.get("ok") is True and out.get("path", path) == path and "data" in out,
                "嘉立创命令未成功，请检查窗口、扩展与运行状态")
        return out["data"]

    async def _official(self, path, args):
        try:
            return await asyncio.wait_for(self._host_call(path, args), 130)
        except asyncio.TimeoutError:
            await self.close()
            raise ToolError("嘉立创响应超时，未自动重发，请先读取状态") from None
        except ToolError:
            await self.close()
            raise
        except (OSError, ValueError, KeyError, IndexError, TypeError):
            await self.close()
            raise ToolError("无法连接嘉立创或回包无效，请检查 LCEDA_PRO_EXE 与客户端") from None

    async def _probe_v1_status(self, session):
        q = {"id": uuid.uuid4().hex, "method": "status", "params": {}}
        reply = await self._official("invoke", {"session": session, "extUuid": EXTENSION,
                                                 "code": CODE_V1_PROBE, "args": q, "timeout": 10000})
        if isinstance(reply, dict) and reply.get("id") == q["id"] and reply.get("ok") is True:
            data = reply.get("data", {})
            if isinstance(data, dict):
                return {**data, "protocolVersion": 1, "compatible": False, "writeBlocked": True, "upgradeRequired": True}
        return None

    async def _invoke(self, session, method, params):
        rid = uuid.uuid4().hex
        action_id = params.get("actionId") or rid
        q = {
            "protocolVersion": PROTOCOL_VERSION,
            "id": rid,
            "actionId": action_id,
            "origin": self.origin,
            "method": method,
            "params": params,
        }
        reply = await self._official("invoke", {"session": session, "extUuid": EXTENSION,
                                                 "code": CODE, "args": q, "timeout": 120000})
        require(isinstance(reply, dict) and reply.get("id") == q["id"], "插件应答与请求不匹配")
        if reply.get("ok") is not True:
            if method == "status" and reply.get("code") == "timeout":
                legacy = await self._probe_v1_status(session)
                if legacy is not None:
                    return legacy
            if reply.get("code") == "protocol_mismatch":
                raise ToolError("插件与工具协议版本不匹配，已拒绝写入，请更新至同版 Prelude")
            error = reply.get("error")
            if method == "firmware" and "hex" in params:
                raise ToolError("插件未确认固件分块，请检查图框、镜像格式及当前状态")
            raise ToolError(error[:600] if isinstance(error, str) and error else "插件执行失败")
        if reply.get("protocolVersion") != PROTOCOL_VERSION:
            raise ToolError("插件未确认协议 v2，已拒绝执行，请升级 Prelude 插件")
        data = reply.get("data", {})
        require(isinstance(data, dict), "插件结果格式错误")
        if method == "firmware":
            # Both local uploads and built-in examples return metadata only.
            for key in ("ref", "uid"):
                if key in params:
                    require(params[key] == data.get(key), "固件回执的主控与目标不符，已停止发送")
            keys = ("frame", "name", "size", "next", "example", "target", "uid", "ref")
            return {k: data[k] for k in keys if type(data.get(k)) in (int, str)}
        return data

    async def call(self, name, arguments):
        require(isinstance(name, str) and name in TOOLS, "未知工具")
        validate(arguments, TOOLS[name][1])
        async with self.lock:
            if name == "cosim_sessions":
                return await self._official("session.list", {})
            params = arguments.copy()
            session = params.pop("session")
            method = name.removeprefix("cosim_")
            if method != "firmware" or "path" not in params:
                return await self._invoke(session, method, params)
            filename, data = image(params.pop("path"))
            offset = 0
            assigned = {k: params[k] for k in ('ref', 'uid') if k in params}
            while offset < len(data):
                chunk = data[offset:offset + CHUNK]
                # The page deduplicates individual writes. Retrying a transfer
                # must reuse each block's ID without colliding with other offsets.
                block = {**params, **assigned}
                if params.get("actionId") and len(data) > CHUNK:
                    block["actionId"] = f"{params['actionId']}:chunk:{offset}"
                ack = await self._invoke(session, method, {
                    **block, "name": filename, "size": len(data), "offset": offset, "hex": chunk.hex()})
                for key in ("ref", "uid"):
                    value = ack.get(key)
                    if isinstance(value, str):
                        assigned[key] = value
                nxt = ack.get("next")
                require(type(nxt) is int and nxt == offset + len(chunk), "固件分块确认偏移不符，已停止发送")
                offset = nxt
            # Whitelist the transfer receipt, never echo args, the path or a chunk.
            return {"frame": params["frame"], "name": filename, "size": len(data), "next": offset, **assigned}


def rpc_error(rid, code, text):
    return {"jsonrpc": "2.0", "id": rid, "error": {"code": code, "message": text}}


async def dispatch(client, message):
    if not isinstance(message, dict) or message.get("jsonrpc") != "2.0" or not isinstance(message.get("method"), str):
        return rpc_error(None, -32600, "Invalid Request")
    if "id" not in message:  # Notifications never receive replies.
        return None
    rid = message["id"]
    if type(rid) not in (str, int):
        return rpc_error(None, -32600, "Invalid Request")
    method = message["method"]
    params = message.get("params", {})
    if not isinstance(params, dict):
        return rpc_error(rid, -32602, "Invalid params")
    if method == "initialize":
        version = params.get("protocolVersion")
        if version not in ("2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"):
            version = PROTOCOL
        result = {"protocolVersion": version, "capabilities": {"tools": {}, "prompts": {}}, "serverInfo": INFO}
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = catalog()
    elif method == "prompts/list":
        result = {"prompts": [THERMAL_PROMPT]}
    elif method == "prompts/get":
        if params.get("name") != THERMAL_PROMPT["name"]:
            return rpc_error(rid, -32602, "Unknown prompt")
        try:
            result = thermal_prompt(params.get("arguments", {}))
        except ToolError as exc:
            return rpc_error(rid, -32602, str(exc))
    elif method == "tools/call":
        name = params.get("name")
        if not isinstance(name, str) or name not in TOOLS:
            return rpc_error(rid, -32602, "Unknown tool")
        try:
            data = await client.call(name, params.get("arguments", {}))
            result = {"content": [{"type": "text", "text": encode(data)}], "isError": False}
            if isinstance(data, dict):
                result["structuredContent"] = data
        except ToolError as exc:
            result = {"content": [{"type": "text", "text": str(exc)}], "isError": True}
    else:
        return rpc_error(rid, -32601, "Method not found")
    return {"jsonrpc": "2.0", "id": rid, "result": result}


async def serve(client, reader, writer):
    while line := reader.readline():
        try:
            message = json.loads(line)
        except (ValueError, RecursionError):
            reply = rpc_error(None, -32700, "Parse error")
        else:
            try:
                reply = await dispatch(client, message)
            except Exception:
                rid = message.get("id") if isinstance(message, dict) else None
                reply = rpc_error(rid, -32603, "Internal error")
        if reply is not None:
            writer.write((encode(reply) + "\n").encode("utf-8", "backslashreplace"))
            writer.flush()


async def main(args):
    async with Client() as client:
        if not args or args == ["--stdio"]:
            await serve(client, sys.stdin.buffer, sys.stdout.buffer)
            return 0
        try:
            if args == ["--list"]:
                data = catalog()
            else:
                require(len(args) <= 2 and args[0] in TOOLS, "用法：server.py [--stdio | --list | cosim_工具名 [JSON参数]]")
                data = await client.call(args[0], json.loads(args[1]) if len(args) == 2 else {})
            result, status = data, 0
        except ToolError as exc:
            result, status = {"error": str(exc)}, 1
        except (ValueError, RecursionError):
            result, status = {"error": "JSON 格式不正确"}, 1
        sys.stdout.buffer.write((encode(result) + "\n").encode("utf-8", "backslashreplace"))
        return status


if __name__ == "__main__":
    try:
        sys.exit(asyncio.run(main(sys.argv[1:])))
    except (KeyboardInterrupt, BrokenPipeError):
        sys.exit(1)
