#!/usr/bin/env python3
"""Read or update the coordinator from a worker host."""

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("op", help="Coordinator operation, for example inbox or claim")
    parser.add_argument("input", nargs="?", help="JSON file or - for stdin")
    parser.add_argument("key", nargs="?", help="Stable idempotency key for writes")
    args = parser.parse_args()
    base = os.environ.get("COORD_URL", "").rstrip("/")
    url = urllib.parse.urlsplit(base)
    if not (url.scheme == "https" or (url.scheme == "http" and url.hostname == "127.0.0.1")):
        raise ValueError("Set COORD_URL to an HTTPS or loopback URL")
    if not url.hostname or url.username or url.password or url.query or url.fragment:
        raise ValueError("Invalid coordination URL")
    token_file = os.environ.get("COORD_TOKEN_FILE")
    if token_file:
        with open(token_file, encoding="utf-8") as source:
            token = source.read().strip()
    else:
        token = os.environ.get("COORD_TOKEN", "")
    if not token:
        raise ValueError("Set COORD_TOKEN_FILE or COORD_TOKEN")
    payload = {}
    if args.input == "-":
        payload = json.load(sys.stdin)
    elif args.input:
        with open(args.input, encoding="utf-8") as source:
            payload = json.load(source)
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    if args.key:
        headers["Idempotency-Key"] = args.key
    request = urllib.request.Request(
        base + "/v1", json.dumps({"op": args.op, "input": payload}).encode(), headers
    )
    opener = urllib.request.build_opener(NoRedirect)
    try:
        with opener.open(request, timeout=8) as response:
            print(json.dumps(json.load(response)["result"], indent=2))
    except urllib.error.HTTPError as error:
        print(f"Coordinator HTTP {error.code}: {error.read().decode()[:400]}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
