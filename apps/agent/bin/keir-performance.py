#!/usr/bin/env python3
"""Build a read-only operations report from Keir's live records and provider meters."""
import argparse
import collections
import html
import fcntl
import json
import math
import os
from pathlib import Path
import sqlite3
import tempfile
from datetime import datetime, timedelta, timezone

UTC = timezone.utc
TOKEN_FIELDS = ("input", "cache_read", "cache_write", "output", "reasoning")
MODEL_PRICING = "https://cloud.google.com/model-garden/pricing"
CODEX_PRICING = "https://developers.openai.com/api/docs/models/gpt-6.2-sol"


def lines(path):
    if path.exists():
        with path.open("rb") as stream:
            for raw in stream:
                try:
                    row = json.loads(raw)
                except (ValueError, UnicodeDecodeError):
                    continue  # Interrupted streams can end mid-event.
                if isinstance(row, dict):
                    yield row


def read_json(path, default):
    return json.loads(path.read_bytes()) if path.exists() else default


def utc(seconds):
    return datetime.fromtimestamp(seconds, UTC).isoformat(timespec="seconds")


def stamp(value):
    if isinstance(value, (int, float)):
        return value / 1000  # Feedback timestamps are Unix milliseconds.
    return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()


def count(value):
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError("Invalid provider token count")
    return value


def token_values(uncached, read, write, output, thinking):
    return tuple(map(count, (uncached, read, write, output, thinking)))


def equivalent(provider, model, tokens, at):
    inp, read, write, out, _ = tokens
    if model == "gemini-4-neon" and at[:10] < "2027-01-12":
        return (3 * inp + .15 * read + 15 * out) / 1e6
    if provider == "codex" and model == "gpt-6.2-sol":
        # Standard tier, 30-minute writes. Apply the long rate per request.
        long = inp + read + write > 272000
        return ((inp * 2 + read * .1 + write * 2.5) * (2 if long else 1)
                + out * (15 if long else 10)) / 1e6
    return None


def meter_events(path, provider, ticket, modified, issues=None):
    """Emit only numeric usage and provenance. Never persist transcript contents."""
    meta = read_json(path.parent / "invocation.json", {}) if provider != "codex" else {}
    model = meta.get("model") or "unknown"
    fallback = utc(modified)
    previous = None
    conversation = None
    gemini_steps = set()
    for row in lines(path):
        try:
            if provider == "agy":
                if row.get("event") == "init":
                    model = row.get("init", {}).get("model") or "unknown"
                    conversation = row.get("conversation_id")
                step = row.get("step_update", {})
                usage = step.get("usage")
                if usage is not None and step.get("state") in ("DONE", "ERROR"):
                    ident = (step.get("conversation_id") or conversation, step.get("step_index"))
                    if ident in gemini_steps:
                        continue
                    gemini_steps.add(ident)
                    key = f"agy/{ident[0]}/{ident[1]}"
                else:
                    result = row.get("result") or {}
                    usage = result.get("usage")
                    if not usage or gemini_steps:
                        continue
                    key = f"agy/final/{path.parent.name}/{ticket}"
                # Stream usage reports cache reads separately; output includes thinking.
                tokens = token_values(usage["input_tokens"], usage["cache_read_tokens"], 0,
                                      usage["output_tokens"], usage["thinking_tokens"])
                at, charge = fallback, None
            elif provider == "opencode":
                part = row.get("part", {})
                if row.get("type") != "step_finish" or not part.get("tokens"):
                    continue
                t = part["tokens"]
                cache = t.get("cache", {})
                tokens = token_values(t["input"], cache["read"], cache["write"],
                                      t["output"] + t["reasoning"], t["reasoning"])
                at = utc(row["timestamp"] / 1000)
                model = part.get("modelID") or meta.get("model") or "unreported model"
                key = "opencode/" + part["id"]
                charge = part.get("cost")
                if not isinstance(charge, (int, float)) or not math.isfinite(charge) or charge < 0:
                    charge = None
            else:
                payload = row.get("payload", {})
                if row.get("type") == "session_meta":
                    conversation = payload.get("id")
                if row.get("type") == "turn_context":
                    model = payload.get("model") or "unknown"
                info = payload.get("info") or {}
                if payload.get("type") != "token_count" or not info.get("last_token_usage"):
                    continue
                totals = info.get("total_token_usage")
                if not totals or totals == previous:
                    continue  # Codex repeats its last meter on rate-limit updates.
                previous = totals
                t = info["last_token_usage"]
                read, write = t["cached_input_tokens"], t.get("cache_write_input_tokens", 0)
                tokens = token_values(t["input_tokens"] - read - write, read, write,
                                      t["output_tokens"], t["reasoning_output_tokens"])
                key = f"codex/{conversation or path.name}/{totals['total_tokens']}"
                at, charge = row["timestamp"], None
            usd = charge if charge is not None else equivalent(provider, model, tokens, at)
            yield (key, stamp(at), ticket, provider, model, *tokens, usd)
        except (KeyError, TypeError, ValueError, OverflowError):
            if issues is not None:
                issues["unreadable_meters"] += 1



def collect(db, state):
    db.execute("CREATE TABLE IF NOT EXISTS sources(path TEXT PRIMARY KEY, size INTEGER, mtime INTEGER, metered INTEGER, provider TEXT)")
    db.execute("""CREATE TABLE IF NOT EXISTS meter(id TEXT PRIMARY KEY, time REAL, ticket INTEGER,
        provider TEXT, model TEXT, input INTEGER, cache_read INTEGER, cache_write INTEGER,
        output INTEGER, reasoning INTEGER, usd REAL)""")
    db.execute("CREATE TABLE IF NOT EXISTS meter_issues(path TEXT PRIMARY KEY, unreadable INTEGER)")
    patterns = {"agy": "agy/wake-*/transcript.jsonl", "opencode": "opencode/wake-*/transcript.jsonl",
                "codex": "codex-home/sessions/*/*/*/*.jsonl"}
    with db:
        for provider, pattern in patterns.items():
            for src in (state / "sessions").glob("ticket-*/" + pattern):
                rel = src.relative_to(state / "sessions")
                stat = src.stat()
                old = db.execute("SELECT size,mtime FROM sources WHERE path=?", (str(rel),)).fetchone()
                if old == (stat.st_size, stat.st_mtime_ns):
                    continue
                ticket = int(rel.parts[0].removeprefix("ticket-"))
                metered = False
                issues = collections.Counter()
                for event in meter_events(src, provider, ticket, stat.st_mtime, issues):
                    db.execute("INSERT OR IGNORE INTO meter VALUES (?,?,?,?,?,?,?,?,?,?,?)", event)
                    metered = True
                db.execute("INSERT OR REPLACE INTO meter_issues VALUES (?,?)", (str(rel), issues["unreadable_meters"]))
                db.execute("INSERT OR REPLACE INTO sources VALUES (?,?,?,?,?)",
                           (str(rel), stat.st_size, stat.st_mtime_ns, metered, provider))


def summary(db, state, since, until):
    def within(at):
        return at and since <= stamp(at) <= until
    wakes = [r for r in lines(state / "wakes.jsonl") if within(r.get("at"))]
    responses = {r["messageId"]: r for r in lines(state / "response-times.jsonl") if within(r.get("messageAt"))}
    times = sorted(r["firstPostMs"] / 1000 for r in responses.values() if r.get("firstPostMs") is not None)
    feedback = [v for v in read_json(state / "answer-feedback.json", {}).values() if within(v.get("at"))]
    by_ticket = collections.defaultdict(collections.Counter)
    routes = collections.defaultdict(collections.Counter)
    for w in wakes:
        route = " / ".join(str(w.get(k) or "default") for k in ("provider", "model", "effort")) if w.get("provider") else "Historical route unrecorded"
        routes[route].update(runs=1, finished=int(bool(w.get("finished"))), errors=int(bool(w.get("error"))),
                             timeouts=int(bool(w.get("timedOut"))), resolutions=w.get("effects", []).count("resolve"))
        bucket = by_ticket[w["ticket"]]
        bucket["runs"] += 1
        bucket["posts"] += w.get("posts", 0)
        bucket["resolutions"] += w.get("effects", []).count("resolve")
    for vote in feedback:
        by_ticket[vote["ticket"]][vote["vote"]] += 1
    for p in (state / "tickets").glob("ticket-*.json"):
        ticket = read_json(p, {})
        receipts = ticket.get("receipts", {}).get("fixLive", [])
        if any(within(r.get("at")) for r in receipts):
            by_ticket[ticket["ticket"]]["verified"] = 1
    by_model = {}
    totals = ",".join("SUM(" + col + ")" for col in TOKEN_FIELDS)
    sql = f"""SELECT provider,model,ticket,COUNT(*),COUNT(usd),SUM(usd),{totals}
              FROM meter WHERE time BETWEEN ? AND ? GROUP BY provider,model,ticket"""
    for provider, model, ticket, requests, priced, usd, *tokens in db.execute(sql, (since, until)):
        key = provider + " / " + model
        if key not in by_model:
            by_model[key] = collections.Counter()
        for bucket in [by_model[key], by_ticket[ticket]]:
            bucket.update(dict(zip(TOKEN_FIELDS, tokens)))
            bucket.update(requests=requests, priced=priced)
            if priced:
                bucket["usd"] += usd
    return {"runs": len(wakes), "finished": sum(bool(w.get("finished")) for w in wakes),
            "errors": sum(bool(w.get("error")) for w in wakes), "timeouts": sum(bool(w.get("timedOut")) for w in wakes),
            "ticket_count": len({w["ticket"] for w in wakes}), "replies": sum(b["posts"] for b in by_ticket.values()),
            "resolutions": sum(b["resolutions"] for b in by_ticket.values()), "verified": sum(b["verified"] for b in by_ticket.values()),
            "observed_messages": len(responses), "timed_replies": len(times),
            "p50_seconds": times[math.ceil(.5 * len(times)) - 1] if times else None,
            "p90_seconds": times[math.ceil(.9 * len(times)) - 1] if times else None,
            "up": sum(v["vote"] == "up" for v in feedback), "down": sum(v["vote"] == "down" for v in feedback),
            "models": by_model, "tickets": by_ticket, "routes": routes,
            "feedback": [{"at": utc(stamp(v["at"])), "ticket": v["ticket"], "voter": v.get("voter"),
                          "vote": v["vote"], "reason": (v.get("reason") or "")[:400]}
                         for v in sorted(feedback, key=lambda v: stamp(v["at"]), reverse=True)]}


def table(headers, rows):
    def cells(tag, items):
        return "".join(f"<{tag}>{html.escape(str(item))}</{tag}>" for item in items)
    return ("<div class=scroll><table><thead><tr>" + cells("th", headers) + "</tr></thead><tbody>"
            + "".join("<tr>" + cells("td", row) + "</tr>" for row in rows) + "</tbody></table></div>")


def usd(b):
    return f"${b['usd']:,.2f}" if b.get("priced") else "—"


def latency(s):
    return f"{s:,.0f}s" if s is not None else "—"


def render(report):
    sections = []
    for label, stats in report["periods"].items():
        models = table(["Provider / model", "Meter records", "Uncached input", "Cache reads", "Cache writes",
                        "Output incl. reasoning", "Reasoning", "Priced records", "USD equivalent"],
                       ([m, f"{b['requests']:,}", *(f"{b[k]:,}" for k in TOKEN_FIELDS),
                         f"{b['priced']:,}", usd(b)] for m, b in sorted(stats["models"].items())))
        activity = table(["Ticket runs", "Finished", "Errors", "Timeouts", "Tickets worked", "Replies",
                          "Resolution actions", "Tickets with a live fix receipt", "Positive votes", "Negative votes"],
                         [[stats[k] for k in ("runs","finished","errors","timeouts","ticket_count","replies","resolutions","verified","up","down")]])
        tickets = sorted(stats["tickets"].items(), key=lambda item: (-item[1]["runs"], -item[1]["requests"], item[0]))
        breakdown = table(["Ticket / channel", "Runs", "Replies", "Resolutions", "Live fix receipt", "Votes + / −",
                           "Meter records", "USD equivalent"],
                          ([{0:"Public channels",-1:"New-player help"}.get(n, n), b["runs"], b["posts"],
                            b["resolutions"], b["verified"], f"{b['up']} / {b['down']}", b["requests"], usd(b)]
                           for n,b in tickets))
        votes = table(["UTC", "Ticket", "Voter", "Vote", "Comment"],
                      ([v["at"][:16], v["ticket"], v["voter"], v["vote"], v["reason"] or "—"] for v in stats["feedback"]))
        routes = table(["Provider / model / effort", "Runs", "Finished", "Errors", "Timeouts", "Resolutions"],
                       ([name, *(b[k] for k in ("runs", "finished", "errors", "timeouts", "resolutions"))]
                        for name, b in sorted(stats["routes"].items())))
        sections.append(f"<section><h2>{label}</h2>{activity}<p>First reply · median {latency(stats['p50_seconds'])}, "
                        f"90th percentile {latency(stats['p90_seconds'])}. Timed replies for {stats['timed_replies']} "
                        f"of {stats['observed_messages']} observed messages.</p>{models}"
                        f"<details><summary>Ticket and channel breakdown</summary>{breakdown}</details>"
                        f"<details><summary>Performance by configured model</summary>{routes}</details>"
                        f"<details><summary>Answer feedback</summary>{votes}</details></section>")
    trend = table(["UTC day", "Ticket runs", "Tickets worked", "Resolution actions", "Votes + / −",
                   "Meter records", "USD equivalent"], report["days"])
    coverage = table(["Usage source", "Files examined", "Files with a meter"], report["coverage"])
    return f"""<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Keir performance and usage</title><style>
body{{font:16px/1.5 system-ui,sans-serif;max-width:1180px;margin:auto;padding:2rem;color:#1b2b35;background:#fafbf9}}
h1,h2{{line-height:1.2}}section{{border-top:1px solid #9cacaf;margin:2rem 0;padding-top:.5rem}}
.scroll{{overflow-x:auto}}table{{border-collapse:collapse;font-variant-numeric:tabular-nums;width:100%;margin:.6rem 0}}
td,th{{text-align:right;padding:.45rem .6rem;border-bottom:1px solid #ccd5d5}}td:first-child,th:first-child{{text-align:left}}
th{{font-size:.84rem}}summary{{cursor:pointer;color:#125267}}a{{color:#125267}}</style>
<h1>Keir performance and usage</h1><p>Updated {html.escape(report['at'])} · UTC</p>
{''.join(sections)}<h2>Daily trend</h2>{trend}<h2>Coverage and pricing</h2>{coverage}
<p>Activity counts come from ticket runs. Public channels and new-player help appear in usage.
Votes reflect the latest recorded choice per voter and answer. Resolution actions count Keir closing a ticket.
A live fix receipt records Keir verifying a fix. Timed replies use messages with a recorded first post.</p>
<p>Gemini and OpenAI costs use standard API list prices applied to observed model traffic.
OpenCode contributes its reported step cost. Subscription fees, credits, tool charges and actual invoice amounts are unavailable here.
Unrecognized meter records: {report['unreadable_meters']}. Missing meter records and unpriced models are excluded from dollar totals. Reasoning is included in output.
Gemini steps use the time of the transcript capture when the CLI supplies no timestamp.
Codex sources are native session logs; Gemini and OpenCode sources are individual runs.</p>
<p><a href="{MODEL_PRICING}">Google pricing</a> · <a href="{CODEX_PRICING}">OpenAI pricing</a></p></html>"""


def atomic(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as tmp:
        tmp.write(content)
    os.replace(tmp.name, path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state", type=Path, default=Path("/var/lib/keir-slim"))
    parser.add_argument("--html", type=Path)
    args = parser.parse_args()
    state = args.state
    if not (state / "wakes.jsonl").is_file():
        parser.error("Keir wake records are unavailable")
    # Serialize manual refreshes with the timer through collection and publication.
    lock = (state / "performance.lock").open("a")
    fcntl.flock(lock, fcntl.LOCK_EX)
    db = sqlite3.connect(state / "performance.sqlite", timeout=60)
    with db:
        collect(db, state)
    now = datetime.now(UTC)
    periods = {label: summary(db, state, (now - span).timestamp(), now.timestamp())
               for label, span in [("Last 24 hours", timedelta(days=1)), ("Last 7 days", timedelta(days=7)), ("Last 30 days", timedelta(days=30))]}
    coverage = db.execute("SELECT provider,COUNT(*),SUM(metered) FROM sources GROUP BY provider").fetchall()
    days = []
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    for offset in range(7):
        start = midnight - timedelta(days=offset)
        end = min(now, start + timedelta(days=1) - timedelta(microseconds=1))
        daily = summary(db, state, start.timestamp(), end.timestamp())
        billing = collections.Counter()
        for model in daily["models"].values():
            billing.update(model)
        days.append([start.date().isoformat(), daily["runs"], daily["ticket_count"], daily["resolutions"],
                     f"{daily['up']} / {daily['down']}", billing["requests"], usd(billing)])
    unreadable = db.execute("SELECT COALESCE(SUM(unreadable),0) FROM meter_issues").fetchone()[0]
    report = {"unreadable_meters": unreadable, "at": utc(now.timestamp()), "periods": periods, "days": days, "coverage": coverage}
    atomic(state / "performance.json", json.dumps(report, indent=2))
    if args.html:
        atomic(args.html, render(report))
    db.close()
    lock.close()


if __name__ == "__main__":
    main()
