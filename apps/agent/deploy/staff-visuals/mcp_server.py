"""Render bounded, offline visuals for Andy's staff Discord profiles."""

import asyncio
import base64
import html as markup
import io
import json
import logging
import math
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
from typing import Annotated, Literal
from urllib.parse import urlparse

from mcp import types
from mcp.server import Server
from mcp.server.stdio import stdio_server
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

STATE = Path("/var/lib/hermes-staff")
CACHE = STATE / "cache" / "images"
WORKSPACES = STATE / "developer-workspaces"
RUNTIME = Path(__file__).parent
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


class Chart(Input):
    title: Title
    kind: Literal["bar", "line"]
    labels: list[Label] = Field(min_length=1, max_length=400)
    values: list[float | str] = Field(min_length=1, max_length=400)
    unit: Label = ""
    subtitle: Annotated[str, Field(max_length=160)] = ""
    footer: Annotated[str, Field(max_length=160)] = ""

    @field_validator("values", mode="after")
    @classmethod
    def coerce_values(cls, items):
        out = []
        for item in items:
            if isinstance(item, bool):
                raise ValueError("Chart values must be numeric, not booleans.")
            try:
                num = float(item)
            except (TypeError, ValueError):
                raise ValueError("Chart values must be numeric.") from None
            if not math.isfinite(num) or num < -1e15 or num > 1e15:
                raise ValueError("Chart values must be finite numbers between -1e15 and 1e15.")
            out.append(num)
        return out


class Table(Input):
    title: Title
    columns: list[Label] = Field(min_length=1, max_length=8)
    rows: list[list[Annotated[str, Field(max_length=160)]]] = Field(min_length=1, max_length=30)


class Place(Input):
    name: Label
    longitude: Longitude
    latitude: Latitude


class Map(Input):
    title: Title
    points: list[Place] = Field(default_factory=list, max_length=40)
    polygons: list[Annotated[list[Coordinate], Field(min_length=3, max_length=800)]] = Field(
        default_factory=list, max_length=12, description="Optional outlines as rings of [longitude, latitude] coordinates."
    )


ALLOWED_LIVE_HOSTS = {"www.ahousedividedgame.com", "ahousedividedgame.com", "staging.ahousedividedgame.com"}
ALLOWED_SPILLOVER_DIRS = (
    STATE / "cache" / "spillover",
    STATE / "profiles" / "dev-bot" / "cache" / "spillover",
    STATE / "profiles" / "dev-chat-4" / "cache" / "spillover",
    STATE / "profiles" / "mod-bot" / "cache" / "spillover",
    STATE / "profiles" / "mod-chat" / "cache" / "spillover",
    STATE / "profiles" / "support" / "cache" / "spillover",
)
MAX_SPILLOVER_CHARS = 24_000


class LayoutInspection(Input):
    url: str | None = Field(default=None, max_length=500, description="Allowlisted AHD game HTTPS URL (www.ahousedividedgame.com or staging.ahousedividedgame.com).")
    workspace_id: str | None = Field(default=None, min_length=32, max_length=32)
    entry: str | None = Field(default=None, max_length=240, description="Workspace-relative HTML file when inspecting workspace output.")
    assets: list[Annotated[str, Field(max_length=240)]] = Field(default_factory=list, max_length=100)
    width: int = Field(default=360, ge=320, le=1600)
    height: int = Field(default=780, ge=240, le=1400)
    dpr: int = Field(default=3, ge=1, le=4)
    is_mobile: bool = True
    full_page: bool = False
    settle_ms: int = Field(default=1500, ge=0, le=5000)


class SpilloverRead(Input):
    path: str = Field(min_length=1, max_length=400, description="Spillover file path returned when a large tool response spilled to disk.")
    offset: int = Field(default=0, ge=0)
    max_chars: int = Field(default=16000, ge=200, le=MAX_SPILLOVER_CHARS)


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


def document(title, body):
    return f"""<!doctype html><meta charset="utf-8"><style>
    *{{box-sizing:border-box}} body{{margin:0;padding:32px;background:#f0f3f9;color:#14243a;
    font:16px/1.45 system-ui,sans-serif}} main{{padding:22px 26px;background:#fff;border-radius:16px}}
    h1{{font-size:27px;margin:0 0 16px;overflow-wrap:anywhere}} svg{{width:100%;display:block}}
    .sub{{margin:-8px 0 14px;color:#52657a;font-size:14px}}
    .foot{{margin:12px 0 0;color:#52657a;font-size:13px}}
    svg text{{fill:#374b65;font-family:system-ui,sans-serif}}
    table{{width:100%;border-collapse:collapse;table-layout:fixed}} th,td{{text-align:left;
    padding:8px 11px;overflow-wrap:anywhere;vertical-align:top}} th{{background:#e2ebf8}}
    tr:nth-child(even){{background:#f1f5fa}}
    </style><main><h1>{markup.escape(title)}</h1>{body}</main>"""


def format_tick(value):
    if value == 0:
        return "0"
    mag = abs(value)
    if mag >= 1e9:
        return f"{value / 1e9:.3g}bn"
    if mag >= 1e6:
        return f"{value / 1e6:.3g}m"
    if mag >= 1e3:
        return f"{value / 1e3:.3g}k"
    return f"{value:.4g}"


def render_chart(spec):
    if len(spec.labels) != len(spec.values):
        raise ValueError("Provide one value per label.")
    low, high = min(spec.values), max(spec.values)
    if spec.kind == "bar":
        low, high = min(0, low), max(0, high)
    if low == high:
        margin = abs(low) * 0.1 or 1
        low, high = low - margin, high + margin
    labels = [label[:30] + "…" if len(label) > 31 else label for label in spec.labels]
    total = len(labels)
    stride = 1 if total <= 24 else max(1, math.ceil(total / 14))
    visible = []
    for index, label in enumerate(labels):
        is_last = index == total - 1
        near_last = (total - 1 - index) < max(1, stride // 2) and not is_last
        if index % stride == 0 and not near_last:
            visible.append((index, label))
        elif is_last and (not visible or visible[-1][0] != index):
            visible.append((index, label))
    longest = max((len(label) for _, label in visible), default=1)
    angle, anchor = (-52, "end") if (longest * 8 > 850 / max(1, len(visible)) - 8) else (0, "middle")
    left = max(92, longest * 7 + 15) if angle else 92
    step = (942 - left) / total

    def ordinate(value):
        return 355 - (value - low) / (high - low) * 320

    grid = []
    for index in range(6):
        value = low + index * (high - low) / 5
        y = ordinate(value)
        if spec.kind == "bar" and abs(y - ordinate(0)) < 14:
            continue
        label = format_tick(value)
        grid.append(f'<path d="M{left} {y:.2f}H942" stroke="#d7e2ef"/><text x="{left-8}" y="{y+4:.2f}" text-anchor="end">{label}</text>')
    unit = f'<text x="{left}" y="19">{markup.escape(spec.unit)}</text>' if spec.unit else ""
    points = [(left + (index + 0.5) * step, ordinate(value)) for index, value in enumerate(spec.values)]
    if spec.kind == "bar":
        zero = ordinate(0)
        grid.append(f'<path d="M{left} {zero:.2f}H942" stroke="#7890aa"/><text x="{left-8}" y="{zero+4:.2f}" text-anchor="end">0</text>')
        width_px = max(1.5, step * 0.72) if total > 24 else step * 0.64
        rx = "1.5" if step < 14 else "3"
        data = [f'<rect x="{x-width_px/2:.2f}" y="{min(y, zero):.2f}" width="{width_px:.2f}" height="{max(1, abs(y-zero)):.2f}" rx="{rx}"/>'
                for x, y in points]
    else:
        coordinates = " ".join(f"{x:.2f},{y:.2f}" for x, y in points)
        data = [f'<polyline points="{coordinates}" fill="none" stroke="#175bb5" stroke-width="3"/>']
        if total <= 80:
            radius = "2.5" if total > 24 else "4"
            data += [f'<circle cx="{x:.2f}" cy="{y:.2f}" r="{radius}"/>' for x, y in points]
    height = 400 + (longest * 6 if angle else 0)
    tick_labels = [
        f'<text transform="translate({points[index][0]:.2f} 373) rotate({angle})" text-anchor="{anchor}">{markup.escape(label)}</text>'
        for index, label in visible
    ]
    graphic = f'<svg viewBox="0 0 960 {height}" font-size="12">{unit}{"".join(grid)}<g fill="#175bb5">{"".join(data)}</g>{"".join(tick_labels)}</svg>'
    parts = []
    if spec.subtitle:
        parts.append(f'<p class="sub">{markup.escape(spec.subtitle)}</p>')
    parts.append(graphic)
    if spec.footer:
        parts.append(f'<p class="foot">{markup.escape(spec.footer)}</p>')
    return "".join(parts), 1040, 900


def render_table(spec):
    if any(len(row) != len(spec.columns) for row in spec.rows):
        raise ValueError("Each row must match the number of columns.")
    headers = "".join(f"<th>{markup.escape(column)}</th>" for column in spec.columns)
    rows = ["<tr>" + "".join(f"<td>{markup.escape(cell)}</td>" for cell in row) + "</tr>" for row in spec.rows]
    table = f"<table><thead><tr>{headers}</tr></thead><tbody>{''.join(rows)}</tbody></table>"
    return table, 1280, 1400


def render_map(spec):
    if not spec.points and not spec.polygons:
        raise ValueError("Provide map points, outline polygons, or both.")
    coordinates = [(point.longitude, point.latitude) for point in spec.points]
    coordinates.extend(coordinate for ring in spec.polygons for coordinate in ring)
    longitudes, latitudes = zip(*coordinates)
    west, east, south, north = min(longitudes), max(longitudes), min(latitudes), max(latitudes)
    scale = min(830 / max(0.002, east - west), 415 / max(0.002, north - south))

    def project(lon, lat):
        return 480 + (lon - (west + east) / 2) * scale, 240 - (lat - (south + north) / 2) * scale

    outlines = []
    for ring in spec.polygons:
        projected = [project(lon, lat) for lon, lat in ring]
        positions = " ".join(f"{x:.2f},{y:.2f}" for x, y in projected)
        outlines.append(f'<polygon points="{positions}" fill="#9cc7ac" stroke="#47735e" stroke-width="1.5"/>')
    pins = []
    for point in spec.points:
        x, y = project(point.longitude, point.latitude)
        anchor, offset = ("end", -9) if x > 680 else ("start", 9)
        pins.append(
            f'<circle cx="{x:.2f}" cy="{y:.2f}" r="5" fill="#175bb5" stroke="white" stroke-width="2"/>'
            f'<text x="{x+offset:.2f}" y="{y+4:.2f}" text-anchor="{anchor}" paint-order="stroke" stroke="white"'
            f' stroke-width="3">{markup.escape(point.name)}</text>'
        )
    grid = '<defs><pattern id="grid" width="48" height="48" patternUnits="userSpaceOnUse"><path d="M0 48V0H48" stroke="#c1d9e8" fill="none"/></pattern></defs>'
    graphic = (f'<svg viewBox="0 0 960 480" font-size="13">{grid}<rect width="960" height="480" rx="8" fill="#e1eff8"/>'
               f'<rect width="960" height="480" fill="url(#grid)"/>{"".join(outlines)}{"".join(pins)}</svg>')
    return graphic, 1040, 760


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


def validate_live_url(raw_url: str) -> str:
    parsed = urlparse(raw_url.strip())
    if parsed.scheme != "https" or parsed.username or parsed.password:
        raise ValueError("Live layout inspection requires a plain https URL with no credentials.")
    host = (parsed.hostname or "").lower()
    if host not in ALLOWED_LIVE_HOSTS:
        raise ValueError("Live layout inspection only allows ahousedividedgame.com and staging.ahousedividedgame.com URLs.")
    return parsed.geturl()


def read_spillover(spec: SpilloverRead) -> dict:
    target = Path(spec.path)
    if target.suffix.lower() not in {".txt", ".json", ".jsonl", ".log", ".md"}:
        raise ValueError("Only text spillover files can be read here.")
    real_target = Path(os.path.realpath(target))
    allowed = False
    for base in ALLOWED_SPILLOVER_DIRS:
        real_base = Path(os.path.realpath(base))
        if real_target.parent == real_base or real_base in real_target.parents:
            allowed = True
            break
    if not allowed:
        raise ValueError("Path must be inside an authorized Hermes spillover directory.")
    fd = os.open(real_target, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "r", encoding="utf-8", errors="replace") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > 20 * 1024 * 1024:
            raise ValueError("Spillover target must be a regular file under 20 MiB.")
        content = stream.read()
    chunk = content[spec.offset : spec.offset + spec.max_chars]
    next_offset = spec.offset + spec.max_chars if spec.offset + spec.max_chars < len(content) else None
    return {
        "path": str(real_target),
        "size_bytes": info.st_size,
        "total_chars": len(content),
        "offset": spec.offset,
        "next_offset": next_offset,
        "text": chunk,
    }


def screenshot_live_or_inspect(spec: LayoutInspection):
    live_url = validate_live_url(spec.url) if spec.url else None
    if live_url and (spec.workspace_id or spec.entry or spec.assets):
        raise ValueError("Choose either url or workspace_id + entry.")
    if not live_url and not (spec.workspace_id and spec.entry):
        raise ValueError("Provide an allowlisted https url or workspace_id + entry.")
    entry, files = (None, {}) if live_url else (spec.entry, workspace_files(Preview(
        workspace_id=spec.workspace_id, entry=spec.entry, assets=spec.assets,
        width=spec.width, height=spec.height, settle_ms=min(1500, spec.settle_ms),
    )))
    request = json.dumps({
        "mode": "inspect",
        "live_url": live_url,
        "entry": entry,
        "files": files,
        "width": spec.width,
        "height": spec.height,
        "dpr": spec.dpr,
        "is_mobile": spec.is_mobile,
        "full_page": spec.full_page,
        "settle_ms": spec.settle_ms,
    }).encode()
    command = [
        "/usr/bin/bwrap",
        *([] if live_url else ["--unshare-all", "--unshare-user", "--disable-userns"]),
        *(["--unshare-ipc", "--unshare-pid", "--unshare-uts", "--unshare-cgroup"] if live_url else []),
        "--die-with-parent", "--new-session", "--cap-drop", "ALL", "--clearenv",
        "--ro-bind", "/usr/lib", "/usr/lib",
        "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
        "--ro-bind", "/usr/lib64", "/usr/lib64", "--ro-bind", "/usr/bin/node", "/usr/bin/node",
        "--ro-bind", "/usr/share/nodejs", "/usr/share/nodejs",
        "--ro-bind", "/usr/share/fonts", "/usr/share/fonts", "--ro-bind", "/usr/share/fontconfig", "/usr/share/fontconfig",
        "--ro-bind-try", "/usr/local/share/fonts", "/usr/local/share/fonts", "--ro-bind", "/etc/fonts", "/etc/fonts",
        *(["--ro-bind", "/etc/resolv.conf", "/etc/resolv.conf", "--ro-bind", "/etc/ssl", "/etc/ssl",
           "--ro-bind-try", "/etc/ca-certificates", "/etc/ca-certificates"] if live_url else []),
        "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
        "--ro-bind", str(RUNTIME / "chromium-1248"), "/chromium",
        "--ro-bind", str(PLAYWRIGHT), "/playwright",
        "--ro-bind", str(RUNTIME / "browser.cjs"), "/browser.cjs",
        "--setenv", "HOME", "/tmp", "--setenv", "PATH", "/usr/bin", "--setenv", "LANG", "C.UTF-8",
        "--chdir", "/tmp", "--", "/usr/bin/node", "/browser.cjs",
    ]
    try:
        result = subprocess.run(command, input=request, capture_output=True, timeout=30, env={}, check=False)
    except subprocess.TimeoutExpired:
        raise ValueError("The layout inspection timed out.") from None
    if result.returncode != 0:
        logging.warning("Layout inspector exited with status %d", result.returncode)
        raise ValueError("The layout inspector could not render that page.")
    payload = json.loads(result.stdout.decode("utf-8"))
    png_bytes = base64.b64decode(payload["png_base64"])
    if not 0 < len(png_bytes) <= MAX_PNG:
        raise ValueError("The captured screenshot exceeds the 6 MiB attachment limit.")
    with Image.open(io.BytesIO(png_bytes), formats=["PNG"]) as image:
        image.verify()
    return png_bytes, payload["metrics"]


def asset(data, content_type):
    return {"data": base64.b64encode(data).decode("ascii"), "type": content_type}


def inline_files(source):
    encoded = source.encode("utf-8")
    if len(encoded) > MAX_HTML:
        raise ValueError("Inline HTML must be 256 KiB or smaller.")
    return {"index.html": asset(encoded, HTML_TYPE)}


def screenshot(entry, files, width, height, settle_ms=0, fit_content=False):
    request = json.dumps({
        "entry": entry, "files": files, "width": width, "height": height,
        "settle_ms": settle_ms, "fit_content": fit_content,
    }).encode()
    command = [
        "/usr/bin/bwrap", "--unshare-all", "--unshare-user", "--disable-userns", "--die-with-parent", "--new-session",
        "--cap-drop", "ALL", "--clearenv", "--ro-bind", "/usr/lib", "/usr/lib",
        "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
        "--ro-bind", "/usr/lib64", "/usr/lib64", "--ro-bind", "/usr/bin/node", "/usr/bin/node",
        "--ro-bind", "/usr/share/nodejs", "/usr/share/nodejs",
        "--ro-bind", "/usr/share/fonts", "/usr/share/fonts", "--ro-bind", "/usr/share/fontconfig", "/usr/share/fontconfig",
        "--ro-bind-try", "/usr/local/share/fonts", "/usr/local/share/fonts", "--ro-bind", "/etc/fonts", "/etc/fonts",
        "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
        "--ro-bind", str(RUNTIME / "chromium-1248"), "/chromium",
        "--ro-bind", str(PLAYWRIGHT), "/playwright",
        "--ro-bind", str(RUNTIME / "browser.cjs"), "/browser.cjs",
        "--setenv", "HOME", "/tmp", "--setenv", "PATH", "/usr/bin", "--setenv", "LANG", "C.UTF-8",
        "--chdir", "/tmp", "--", "/usr/bin/node", "/browser.cjs",
    ]
    try:
        result = subprocess.run(command, input=request, capture_output=True, timeout=RENDER_TIMEOUT_SECONDS, env={}, check=False)
    except subprocess.TimeoutExpired:
        raise ValueError("The preview took too long to render. Try a simpler page.") from None
    if result.returncode == 2:
        raise ValueError("The visual is too tall. Shorten the labels or split the table into smaller parts.")
    if result.returncode == 3:
        raise ValueError("The preview script threw an error or produced NaN/invalid SVG coordinates. Fix the script or use render_chart instead.")
    if result.returncode:
        # Child output may contain page details. Keep diagnostics bounded and free of input data.
        logging.warning("Isolated visual renderer exited with status %d", result.returncode)
        raise ValueError("The isolated renderer could not capture that page.")
    if not 0 < len(result.stdout) <= MAX_PNG:
        raise ValueError("The PNG exceeds the 6 MiB attachment limit.")
    with Image.open(io.BytesIO(result.stdout), formats=["PNG"]) as image:
        if image.width != width or not 1 <= image.height <= height:
            raise ValueError("The rendered PNG has unexpected dimensions.")
        image.verify()
    return result.stdout


RENDERERS = {
    "render_chart": (Chart, render_chart, "Render up to 400 labelled data points as a bar or line chart PNG (optional subtitle and footer). Always prefer this over render_preview for bar and line charts."),
    "render_table": (Table, render_table, "Render a table with up to 8 columns and 30 rows as a PNG."),
    "render_map": (Map, render_map, "Plot labelled longitude/latitude points and optional outline polygons as a map PNG."),
    "render_preview": (Preview, None, "Capture standalone HTML or a local HTML page and selected assets from this channel's repository workspace. The browser runs offline. No live URLs."),
    "inspect_page_layout": (LayoutInspection, None, "Render an allowlisted live AHDGame HTTPS URL or local workspace HTML at a specified viewport/DPR/mobile context, returning both a PNG screenshot (MEDIA line) and measured DOM overflow geometry (scrollWidth, clientWidth, overflowing elements)."),
    "read_spillover_file": (SpilloverRead, None, "Read a large tool response that spilled to a Hermes cache spillover file, in bounded paginated slices."),
}
TOOLS = [
    types.Tool(
        name=name, description=f"{description}" + ("" if name == "read_spillover_file" else " Copy the returned MEDIA tag onto its own line in the Discord reply."),
        input_schema=model.model_json_schema(),
        annotations=types.ToolAnnotations(read_only_hint=True, destructive_hint=False, open_world_hint=name == "inspect_page_layout"),
    )
    for name, (model, _, description) in RENDERERS.items()
]


def save_png_to_cache(prefix: str, png: bytes) -> str:
    CACHE.mkdir(parents=True, mode=0o700, exist_ok=True)
    if CACHE.resolve() != STATE.resolve() / "cache" / "images":
        raise ValueError("The Hermes image cache is unavailable.")
    with tempfile.NamedTemporaryFile(dir=CACHE, prefix=".visual-") as image:
        image.write(png)
        image.flush()
        destination = CACHE / f"{prefix}-{Path(image.name).name.removeprefix('.visual-')}.png"
        os.link(image.name, destination)
    return f"MEDIA:{destination}"


def render(name, arguments):
    model, renderer, _ = RENDERERS[name]
    spec = model.model_validate(arguments)
    if name == "read_spillover_file":
        return json.dumps(read_spillover(spec))
    if name == "inspect_page_layout":
        png, metrics = screenshot_live_or_inspect(spec)
        media = save_png_to_cache("layout", png)
        return f"{media}\n{json.dumps(metrics)}"
    if renderer:
        body, width, height = renderer(spec)
        png = screenshot("index.html", inline_files(document(spec.title, body)), width, height, fit_content=True)
    else:
        if spec.html is not None and (spec.workspace_id or spec.entry or spec.assets):
            raise ValueError("Choose either standalone HTML or a workspace entry.")
        entry, files = ("index.html", inline_files(spec.html)) if spec.html is not None else (spec.entry, workspace_files(spec))
        png = screenshot(entry, files, spec.width, spec.height, spec.settle_ms)
    return save_png_to_cache(name.removeprefix("render_"), png)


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
    server = Server("staff-visuals", version="1.0", on_list_tools=list_tools, on_call_tool=call_tool)
    async with stdio_server() as (reader, writer):
        await server.run(reader, writer, server.create_initialization_options())


if __name__ == "__main__":
    asyncio.run(main())
