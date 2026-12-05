"""Run inside Blender (background): load the extracted MCP add-on and serve the bridge on localhost.

usage: blender --background --online-mode --python run_bridge_headless.py -- <addon_dir> [port]
"""
import importlib.util
import sys

argv = sys.argv[sys.argv.index("--") + 1:]
addon_dir = argv[0]
port = argv[1] if len(argv) > 1 else "9876"

spec = importlib.util.spec_from_file_location(
    "blmcp_under_test", addon_dir + "/__init__.py", submodule_search_locations=[addon_dir])
mod = importlib.util.module_from_spec(spec)
sys.modules["blmcp_under_test"] = mod
spec.loader.exec_module(mod)

from blmcp_under_test.cli import cli_execute  # noqa: E402

sys.exit(cli_execute(["--host", "localhost", "--port", port]))
