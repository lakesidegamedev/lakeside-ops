"""Render bounded, offline visuals for Andy's staff Discord profiles."""

import asyncio
import base64
import io
import json
import logging
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
from typing import Annotated, Literal

from mcp import types
from mcp.server import Server
from mcp.server.stdio import stdio_server
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, ValidationError

STATE = Path("/var/lib/hermes-staff")
CACHE = STATE / "cache" / "images"
WORKSPACES = STATE / "developer-workspaces"
RUNTIME = Path(__file__).parent
VISUALS = Path("/opt/lakeside-visuals/current")
PLAYWRIGHT = RUNTIME.parent / "workspace-dependencies/AHDGame/node_modules/playwright-core"
MAX_PNG = 6 * 1024 * 1024
MAX_HTML = 256 * 1024
MAX_ASSETS = 12 * 1024 * 1024
ASSET_TYPES = {
    ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8", ".json": "application/json",
    ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif",
    ".woff": "font/woff", ".woff2": "font/woff2",
}
HTML_TYPE = ASSET_TYPES[".html"]
DIRECTORY = os.O_DIRECTORY | os.O_NOFOLLOW
PATH_PART = re.compile(r"[A-Za-z0-9_@-][A-Za-z0-9_.@ -]*")
Title = Annotated[str, Field(min_length=1, max_length=100)]
Label = Annotated[str, Field(max_length=42)]
Value = Annotated[float, Field(ge=-1e15, le=1e15, allow_inf_nan=False)]
Longitude = Annotated[float, Field(ge=-180, le=180)]
Latitude = Annotated[float, Field(ge=-90, le=90)]
Coordinate = tuple[Longitude, Latitude]
RENDER_TIMEOUT_SECONDS = 23


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Visual(Input):
    title: Title
    subtitle: Annotated[str, Field(max_length=180)] = ""
    source: Annotated[str, Field(max_length=180)] = ""


class Chart(Visual):
    kind: Literal["bar", "line"]
    labels: list[Label] = Field(min_length=1, max_length=24)
    values: list[Value] = Field(min_length=1, max_length=24)
    unit: Label = ""


class Table(Visual):
    columns: list[Label] = Field(min_length=1, max_length=8)
    rows: list[list[Annotated[str, Field(max_length=160)]]] = Field(min_length=1, max_length=30)


class Place(Input):
    name: Label
    longitude: Longitude
    latitude: Latitude


class Map(Visual):
    values: dict[Annotated[str, Field(pattern=r"^[A-Za-z]{2,3}$")], Value] = Field(
        default_factory=dict, max_length=250, description="Numeric values keyed by ISO-2 or ISO-3 country codes."
    )
    unit: Label = ""
    mode: Literal["local", "world"] | None = None
    points: list[Place] = Field(default_factory=list, max_length=40)
    polygons: list[Annotated[list[Coordinate], Field(min_length=3, max_length=800)]] = Field(
        default_factory=list, max_length=12, description="Optional outlines as rings of [longitude, latitude] coordinates."
    )


class Preview(Input):
    html: str | None = Field(default=None, min_length=1, max_length=MAX_HTML, description="Standalone HTML with inline CSS and scripts.")
    workspace_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    entry: str | None = Field(default=None, max_length=240, description="Workspace-relative HTML file.")
    assets: list[Annotated[str, Field(max_length=240)]] = Field(
        default_factory=list, max_length=100, description="Explicit workspace-relative CSS, JS, JSON, image or font files used by the entry."
    )
    width: int = Field(default=1100, ge=320, le=1600)
    height: int = Field(default=740, ge=240, le=1400)
    settle_ms: int = Field(default=150, ge=0, le=1500)


def read_file(root_fd, path, limit):
    """Read a regular workspace file without following symlinks, including parent directories."""
    parts = path.split("/")
    if not all(PATH_PART.fullmatch(part) for part in parts):
        raise ValueError("Use a workspace-relative path with no hidden directories or traversal.")
    directory = os.dup(root_fd)
    try:
        for part in parts[:-1]:
            child = os.open(part, DIRECTORY, dir_fd=directory)
            os.close(directory)
            directory = child
        fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > limit:
                raise ValueError("Preview inputs must be regular files within the size limits.")
            data = stream.read(limit + 1)
            if len(data) > limit:
                raise ValueError("Preview inputs exceed the size limit.")
            return data
    finally:
        os.close(directory)


def workspace_files(spec):
    if not spec.workspace_id or not spec.entry or Path(spec.entry).suffix.lower() not in {".html", ".htm"}:
        raise ValueError("Provide a workspace_id and an HTML entry file.")
    remaining = MAX_ASSETS
    files = {}
    workspace_fd = os.open(WORKSPACES / spec.workspace_id, DIRECTORY)
    try:
        workspace = json.loads(read_file(workspace_fd, "workspace.json", 16384))
        if workspace.get("origin", {}).get("channel") != os.environ["STAFF_VISUALS_CHANNEL_ID"]:
            raise ValueError("Use a repository workspace opened for this Discord channel.")
        source_fd = os.open("source", DIRECTORY, dir_fd=workspace_fd)
        try:
            for path in dict.fromkeys([spec.entry, *spec.assets]):
                content_type = ASSET_TYPES.get(Path(path).suffix.lower())
                if not content_type or (path != spec.entry and content_type == HTML_TYPE):
                    raise ValueError("Use supported static assets referenced by the HTML entry.")
                data = read_file(source_fd, path, min(remaining, MAX_HTML) if path == spec.entry else remaining)
                remaining -= len(data)
                files[path] = asset(data, content_type)
        finally:
            os.close(source_fd)
    finally:
        os.close(workspace_fd)
    return files


def asset(data, content_type):
    return {"data": base64.b64encode(data).decode("ascii"), "type": content_type}


def inline_files(source):
    encoded = source.encode("utf-8")
    if len(encoded) > MAX_HTML:
        raise ValueError("Inline HTML must be 256 KiB or smaller.")
    return {"index.html": asset(encoded, HTML_TYPE)}


def sandbox():
    return [
        "/usr/bin/bwrap", "--unshare-all", "--unshare-user", "--disable-userns", "--die-with-parent", "--new-session",
        "--cap-drop", "ALL", "--clearenv", "--ro-bind", "/usr/lib", "/usr/lib",
        "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
        "--ro-bind", "/usr/lib64", "/usr/lib64", "--ro-bind", "/usr/bin/node", "/usr/bin/node",
        "--ro-bind", "/usr/share/nodejs", "/usr/share/nodejs",
        "--ro-bind", "/usr/share/fonts", "/usr/share/fonts", "--ro-bind", "/usr/share/fontconfig", "/usr/share/fontconfig",
        "--ro-bind-try", "/usr/local/share/fonts", "/usr/local/share/fonts", "--ro-bind", "/etc/fonts", "/etc/fonts",
        "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
        "--setenv", "HOME", "/tmp", "--setenv", "PATH", "/usr/bin", "--setenv", "LANG", "C.UTF-8",
        "--chdir", "/tmp",
    ]


def branded_png(name, spec):
    request = json.dumps({"tool": name, "input": spec.model_dump(exclude_none=True)}).encode()
    command = sandbox() + [
        "--ro-bind", str(VISUALS), "/visuals",
        "--", "/usr/bin/node", "/visuals/lib/visuals/cli.js",
    ]
    try:
        result = subprocess.run(command, input=request, capture_output=True, timeout=RENDER_TIMEOUT_SECONDS, env={}, check=False)
    except subprocess.TimeoutExpired:
        raise ValueError("The visual took too long to render. Try a smaller dataset.") from None
    if result.returncode == 2 and result.stderr:
        raise ValueError(result.stderr[:240].decode("utf-8", "replace"))
    if result.returncode:
        logging.warning("Isolated visual renderer exited with status %d", result.returncode)
        raise ValueError("The isolated renderer could not capture that visual.")
    if not 0 < len(result.stdout) <= MAX_PNG:
        raise ValueError("The PNG exceeds the 6 MiB attachment limit.")
    with Image.open(io.BytesIO(result.stdout), formats=["PNG"]) as image:
        if not (1 <= image.width <= 3200 and 1 <= image.height <= 4400):
            raise ValueError("The rendered PNG has unexpected dimensions.")
        image.verify()
    return result.stdout


def screenshot(entry, files, width, height, settle_ms=0):
    request = json.dumps({
        "entry": entry, "files": files, "width": width, "height": height,
        "settle_ms": settle_ms,
    }).encode()
    command = sandbox() + [
        "--ro-bind", str(RUNTIME / "chromium-1248"), "/chromium",
        "--ro-bind", str(PLAYWRIGHT), "/playwright",
        "--ro-bind", str(RUNTIME / "browser.cjs"), "/browser.cjs",
        "--", "/usr/bin/node", "/browser.cjs",
    ]
    try:
        result = subprocess.run(command, input=request, capture_output=True, timeout=RENDER_TIMEOUT_SECONDS, env={}, check=False)
    except subprocess.TimeoutExpired:
        raise ValueError("The preview took too long to render. Try a simpler page.") from None
    if result.returncode:
        # Child output may contain page details. Keep diagnostics bounded and free of input data.
        logging.warning("Isolated visual renderer exited with status %d", result.returncode)
        raise ValueError("The isolated renderer could not capture that page.")
    if not 0 < len(result.stdout) <= MAX_PNG:
        raise ValueError("The PNG exceeds the 6 MiB attachment limit.")
    with Image.open(io.BytesIO(result.stdout), formats=["PNG"]) as image:
        if image.size != (width, height):
            raise ValueError("The rendered PNG has unexpected dimensions.")
        image.verify()
    return result.stdout


RENDERERS = {
    "render_chart": (Chart, "Render up to 24 labelled data points as a Lakeside-branded bar or line chart PNG."),
    "render_table": (Table, "Render a Lakeside-branded table with up to 8 columns and 30 rows as a PNG."),
    "render_map": (Map, "Render a world country choropleth from ISO-2/ISO-3 values, with optional longitude/latitude overlays. Points or outlines alone default to a local map."),
    "render_world_map": (Map, "Render a Lakeside-branded world map PNG with optional ISO-2/ISO-3 country values, a color legend, top countries, and longitude/latitude overlays."),
    "render_preview": (Preview, "Capture standalone HTML or a local HTML page and selected assets from this channel's repository workspace. The browser runs offline. No live URLs."),
}
TOOLS = [
    types.Tool(
        name=name, description=f"{description} Copy the returned MEDIA tag onto its own line in the Discord reply.",
        input_schema=model.model_json_schema(),
        annotations=types.ToolAnnotations(read_only_hint=True, destructive_hint=False, open_world_hint=False),
    )
    for name, (model, description) in RENDERERS.items()
]


def render(name, arguments):
    model, _ = RENDERERS[name]
    spec = model.model_validate(arguments)
    if name != "render_preview":
        png = branded_png(name, spec)
    else:
        if spec.html is not None and (spec.workspace_id or spec.entry or spec.assets):
            raise ValueError("Choose either standalone HTML or a workspace entry.")
        entry, files = ("index.html", inline_files(spec.html)) if spec.html is not None else (spec.entry, workspace_files(spec))
        png = screenshot(entry, files, spec.width, spec.height, spec.settle_ms)
    CACHE.mkdir(parents=True, mode=0o700, exist_ok=True)
    if CACHE.resolve() != STATE.resolve() / "cache" / "images":
        raise ValueError("The Hermes image cache is unavailable.")
    with tempfile.NamedTemporaryFile(dir=CACHE, prefix=".visual-") as image:
        image.write(png)
        image.flush()
        destination = CACHE / f"{name.removeprefix('render_')}-{Path(image.name).name.removeprefix('.visual-')}.png"
        os.link(image.name, destination)
    return f"MEDIA:{destination}"


async def list_tools(_context, _params):
    return types.ListToolsResult(tools=TOOLS)


async def call_tool(_context, params):
    try:
        if params.name not in RENDERERS:
            raise ValueError("Unknown render tool.")
        async with render_slot:
            text = await asyncio.to_thread(render, params.name, params.arguments or {})
        return types.CallToolResult(content=[types.TextContent(type="text", text=text)])
    except ValidationError as error:
        fields = ", ".join(sorted({".".join(map(str, item["loc"][:-1] or item["loc"])) for item in error.errors()}))[:200]
        message = f"Check the render arguments ({fields})."
    except (OSError, KeyError, TypeError):
        message = "A preview asset or the image cache could not be opened."
    except ValueError as error:
        message = str(error) if type(error) is ValueError else "The preview data could not be decoded."
    return types.CallToolResult(is_error=True, content=[types.TextContent(type="text", text=message)])


async def main():
    global render_slot
    render_slot = asyncio.Lock()
    server = Server("staff-visuals", version="2.0", on_list_tools=list_tools, on_call_tool=call_tool)
    async with stdio_server() as (reader, writer):
        await server.run(reader, writer, server.create_initialization_options())


if __name__ == "__main__":
    asyncio.run(main())
