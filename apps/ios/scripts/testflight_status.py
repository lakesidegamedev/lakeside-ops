#!/usr/bin/env python3
"""Print Andy or Lakeside Ops TestFlight builds and their processing and beta state.
Prints build numbers and states only: no tester names, emails or team ids."""
import importlib.util
import os
import sys
import time
import urllib.parse
from pathlib import Path

spec = importlib.util.spec_from_file_location("apple", Path(__file__).with_name("apple.py"))
apple = importlib.util.module_from_spec(spec)
spec.loader.exec_module(apple)

TARGETS = {
    "andy": ("Andy", "net.lakesidegames.ops"),
    "lakesideops": ("Lakeside Ops", "net.lakesidegames.ops"),
}


def report_uploads(app_id, label):
    try:
        uploads = apple.api(f"apps/{app_id}/buildUploads?" + urllib.parse.urlencode({"limit": 10}))
    except Exception as exc:
        print(f"{label} uploads: unavailable ({type(exc).__name__}: {exc})")
        try:
            uploads = apple.api("buildUploads?" + urllib.parse.urlencode({"filter[app]": app_id, "limit": 10}))
        except Exception as exc2:
            print(f"{label} uploads fallback: unavailable ({type(exc2).__name__}: {exc2})")
            return
    items = sorted(uploads.get("data", []), key=lambda i: (i.get("attributes") or {}).get("createdDate") or "", reverse=True)
    for item in items[:6]:
        attrs = item.get("attributes") or {}
        state = attrs.get("state") or {}
        ver = attrs.get("cfBundleShortVersionString") or "?"
        num = attrs.get("cfBundleVersion") or "?"
        st = state.get("state") or "?"
        created = attrs.get("createdDate") or ""
        errs = [f"{e.get('code')}: {e.get('description')}" for e in (state.get("errors") or [])]
        warns = [f"{w.get('code')}: {w.get('description')}" for w in (state.get("warnings") or [])]
        line = f"{label} upload {ver} build {num}: {st}, created {created}"
        if errs:
            line += " | errors: " + "; ".join(errs)
        if warns:
            line += " | warnings: " + "; ".join(warns)
        print(line)


def main():
    wait = int(float(os.environ.get("WAIT_MINUTES", "0")) * 60)
    scheme = os.environ.get("SCHEME", "andy").strip().lower()
    if scheme not in TARGETS:
        sys.exit("Unknown TestFlight scheme: " + scheme)
    label, bundle = TARGETS[scheme]
    apps = apple.api("apps?" + urllib.parse.urlencode({"filter[bundleId]": bundle}))["data"]
    if len(apps) != 1:
        sys.exit(f"{bundle}: app record missing or ambiguous")
    app_id = apps[0]["id"]
    expected = os.environ.get("EXPECTED_BUILD", "").strip()
    marketing_version = os.environ.get("EXPECTED_VERSION", "").strip()
    deadline = time.time() + wait
    while True:
        builds = apple.api("builds?" + urllib.parse.urlencode({"filter[app]": app_id, "sort": "-uploadedDate", "limit": 5, "include": "preReleaseVersion"}))
        versions = {v["id"]: v["attributes"]["version"] for v in builds.get("included", []) if v["type"] == "preReleaseVersions"}
        rows = []
        for b in builds["data"]:
            detail = apple.api(f"builds/{b['id']}/buildBetaDetail")["data"]["attributes"]
            marketing = versions.get(b["relationships"]["preReleaseVersion"]["data"]["id"], "?") if b.get("relationships", {}).get("preReleaseVersion", {}).get("data") else "?"
            rows.append((marketing, b["attributes"]["version"], b["attributes"]["processingState"], detail.get("internalBuildState"), b["attributes"].get("uploadedDate", "")))
        if expected:
            for build, row in zip(builds["data"], rows):
                marketing, number, state, internal, _ = row
                if number != expected or marketing_version and marketing != marketing_version:
                    continue
                if state in ("INVALID", "FAILED"):
                    sys.exit(f"Build {number} failed processing ({state})")
                if state == "VALID" and internal == "IN_BETA_TESTING":
                    group_filter = {"filter[builds]": build["id"], "filter[isInternalGroup]": "true", "limit": 200}
                    groups = apple.api("betaGroups?" + urllib.parse.urlencode(group_filter))["data"]
                    for group in groups:
                        if not group["attributes"].get("isInternalGroup"):
                            continue
                        testers = apple.api(f"betaGroups/{group['id']}/betaTesters?limit=1")["data"]
                        if testers:
                            print(f"{label} {marketing} build {number}: VALID, IN_BETA_TESTING, assigned to an internal group with testers.")
                            return
            if time.time() >= deadline:
                report_uploads(app_id, label)
                sys.exit(f"Apple has not confirmed internal availability of {marketing_version} build {expected} yet.")
            time.sleep(30)
            continue
        pending = any(r[2] == "PROCESSING" for r in rows[:2])
        if not pending or time.time() >= deadline:
            break
        time.sleep(30)
    for marketing, build, state, internal, uploaded in rows:
        print(f"{label} {marketing} build {build}: {state}, internal testing {internal}, uploaded {uploaded}")
    report_uploads(app_id, label)


if __name__ == "__main__":
    main()
