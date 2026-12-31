#!/usr/bin/env python3
"""Collects what the media site shows: reels, posts, schedule and numbers. Writes data.json and keeps one set of totals a day.

Reads Buffer and the published reel list. Changes nothing on either.
Usage: build.py <state folder> <output file>
State: history.json (daily totals), extra.json ({"reel_of": {post id: reel}, "comments": {reel: text}}), both optional."""
import datetime
import json
import sys
import time
import urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo

BUFFER = "https://mcp.buffer.com/mcp"
KEY, REELS_URL, DIARY = Path("/etc/andy-studio/buffer.key"), Path("/etc/andy-studio/reels.url"), Path("/var/lib/andy-studio/social.json")
HOME = ZoneInfo("America/New_York")
COUNTS = ("views", "reach", "reactions", "comments", "shares", "saves")
RATES = ("averageTimeWatched", "engagementRate")
KEEP_DAYS = 800


def load(path, otherwise):
    try:
        return json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return otherwise


def write(path, value):
    part = Path(str(path) + ".part")
    part.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")))
    part.replace(path)


class Buffer:
    def __init__(self, key):
        self.head = {"Authorization": "Bearer " + key, "Content-Type": "application/json", "Accept": "application/json, text/event-stream", "User-Agent": "studio-assistant/1.0"}
        self._post({"id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "media", "version": "1"}}})
        self._post({"method": "notifications/initialized"})

    def _post(self, message):
        with urllib.request.urlopen(urllib.request.Request(BUFFER, json.dumps({"jsonrpc": "2.0", **message}).encode(), self.head), timeout=60) as answer:
            if answer.headers.get("Mcp-Session-Id"):
                self.head["Mcp-Session-Id"] = answer.headers["Mcp-Session-Id"]
            text = answer.read().decode()
        text = next((line[5:] for line in reversed(text.splitlines()) if line.startswith("data:")), text)
        return json.loads(text) if text.strip() else {}

    def __call__(self, tool, args):
        said = self._post({"id": 2, "method": "tools/call", "params": {"name": tool, "arguments": args}})
        result = said.get("result") or {}
        text = (result.get("content") or [{}])[0].get("text", "")
        if "error" in said or result.get("isError"):
            raise RuntimeError("Buffer said no: " + (text or str(said.get("error")))[:300])
        return json.loads(text)

    def posts(self, home, states, metrics=False):
        found, after = [], None
        for _ in range(40):
            page = self("list_posts", {"organizationId": home, "status": states, "first": 100, **({"after": after} if after else {}), **({"includeMetrics": True} if metrics else {})})
            found += [edge["node"] for edge in page.get("edges") or []]
            info = page.get("pageInfo") or {}
            if not info.get("hasNextPage") or info.get("endCursor") == after:
                break
            after = info["endCursor"]
        return found


def plain(text):
    return " ".join("".join(mark if mark.isalnum() else " " for mark in str(text).replace("'", "").replace("\u2019", "").casefold()).split())


def which_reel(post, reels, diary, known):
    """The reel a post shows: as noted, as sent by the studio, or because it opens with the reel's title or caption."""
    if post["id"] in known:
        return known[post["id"]]
    noted = next((row["reel"] for row in diary if row.get("post") == post["id"] and row.get("reel")), "")
    if noted:
        return noted
    text = post.get("text") or ""
    for row in reversed(diary):
        if row.get("reel") and row["place"] == post["channelService"] and row["text"] == text[:200]:
            return row["reel"]
    start = plain(text)[:160] + " "
    for reel in reels:
        for words in (plain(reel["title"]), plain(reel.get("caption") or "")):
            if len(words) > 8 and start.startswith(words + " "):
                return reel["id"]
    return ""


def with_links(posts, buffer, links, most=40):
    """Where each post is on its network. Buffer tells that one post at a time, so answers are kept."""
    for one in [each for each in reversed(posts) if each["state"] == "sent" and each["id"] not in links][:most]:
        found = buffer("get_post", {"postId": one["id"]}).get("externalLink") or ""
        if found.startswith("https://"):
            links[one["id"]] = found
    for one in posts:
        one["link"] = links.get(one["id"], "")


def shape(post, reel):
    numbers = {one["type"]: one["value"] for one in post.get("metrics") or [] if one.get("value") is not None}
    return {"id": post["id"], "place": post["channelService"], "state": post["status"], "at": post.get("sentAt") or post.get("dueAt") or "", "text": post.get("text") or "", "reel": reel,
            "did": {name: numbers[name] for name in COUNTS + RATES if name in numbers}, "error": str(post["error"])[:200] if post.get("error") else ""}


def totals(posts):
    out = {}
    for one in posts:
        if one["state"] != "sent":
            continue
        mine = out.setdefault(one["place"], dict.fromkeys(("posts", *COUNTS), 0))
        mine["posts"] += 1
        for name in COUNTS:
            mine[name] += one["did"].get(name) or 0
    return out


def remember(history, posts, day):
    """Today's totals replace today's earlier ones. Older days stay as they were."""
    history[day] = {"places": totals(posts), "views": {one["id"]: one["did"]["views"] for one in posts if one["state"] == "sent" and "views" in one["did"]}}
    for old in sorted(history)[:-KEEP_DAYS]:
        del history[old]
    return history


def main(state, out):
    state = Path(state)
    buffer = Buffer(KEY.read_text().strip())
    home = buffer("get_account", {})["organizations"][0]["organizationId"]
    channels = [{"place": one["service"], "name": one["name"], "connected": not one.get("isDisconnected"), "link": buffer("get_channel", {"channelId": one["id"]}).get("externalLink") or ""}
                for one in buffer("list_channels", {"organizationId": home})]
    base = REELS_URL.read_text().strip()
    with urllib.request.urlopen(urllib.request.Request(base + "reels.json", headers={"User-Agent": "studio-assistant/1.0"}), timeout=30) as answer:
        reels = json.loads(answer.read())["reels"]
    extra, diary = load(state / "extra.json", {}), load(DIARY, {}).get("sent") or []
    raw = buffer.posts(home, ["sent"], metrics=True) + buffer.posts(home, ["scheduled", "sending", "draft", "needs_approval", "error"])
    posts = sorted((shape(one, which_reel(one, reels, diary, extra.get("reel_of") or {})) for one in raw), key=lambda one: one["at"])
    links = load(state / "links.json", {})
    with_links(posts, buffer, links)
    write(state / "links.json", links)
    # A half answer from Buffer must not become a day on which everything fell to nothing.
    history = load(state / "history.json", {})
    last = history[max(history)]["places"] if history else {}
    if sum(one["posts"] for one in last.values()) > 2 * sum(one["posts"] for one in totals(posts).values()):
        raise RuntimeError("Buffer returned far fewer posts than last time, so nothing was written.")
    remember(history, posts, f"{datetime.datetime.now(HOME):%Y-%m-%d}")
    write(state / "history.json", history)
    fields = ("id", "title", "about", "kind", "topic", "tags", "state", "hold", "video", "full", "cover")
    write(out, {"at": time.time(), "channels": channels, "posts": posts, "comments": extra.get("comments") or {},
                "reels": [{**{name: one.get(name) or "" for name in fields}, "script": one.get("script") or []} for one in reels],
                "history": {day: {"places": one["places"]} for day, one in history.items()}})
    print(f"{len(posts)} posts, {len(reels)} reels, {len(history)} days")


if __name__ == "__main__":
    main(*sys.argv[1:3])
