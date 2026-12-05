"""Drive the Blender MCP stdio server over JSON-RPC and print what comes back.

usage: python test_blender_mcp.py <path-to-blender_mcp_server.py> [--render]
"""
import json
import subprocess
import sys

server = sys.argv[1]
do_render = "--render" in sys.argv

proc = subprocess.Popen([sys.executable, server], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                        stderr=subprocess.PIPE, text=True, encoding="utf-8")


def rpc(i, method, params=None):
    proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": i, "method": method, "params": params or {}}) + "\n")
    proc.stdin.flush()
    return json.loads(proc.stdout.readline())


def show(label, resp):
    s = json.dumps(resp)
    print("==", label, "==")
    print(s if len(s) < 1500 else s[:1500] + " ...[{} chars]".format(len(s)))


show("initialize", rpc(1, "initialize", {"protocolVersion": "2025-06-18"}))
proc.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}) + "\n")
tools = rpc(2, "tools/list")
print("tools:", [t["name"] for t in tools["result"]["tools"]])
show("scene", rpc(3, "tools/call", {"name": "get_scene_info", "arguments": {}}))
show("exec", rpc(4, "tools/call", {"name": "execute_python", "arguments": {
    "code": "import bpy\nprint('hi')\nresult['n'] = len(bpy.data.objects)\nresult['bad'] = bpy.context.scene"}}))
show("exec-error", rpc(5, "tools/call", {"name": "execute_python", "arguments": {"code": "1/0"}}))
if do_render:
    show("render", rpc(6, "tools/call", {"name": "render_preview", "arguments": {
        "resolution_percent": 10, "samples": 1, "engine": "BLENDER_WORKBENCH"}}))
proc.stdin.close()
proc.wait(timeout=10)
print("stderr:", proc.stderr.read())
