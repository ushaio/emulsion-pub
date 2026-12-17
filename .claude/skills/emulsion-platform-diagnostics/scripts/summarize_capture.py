#!/usr/bin/env python3
"""Summarize an Emulsion platform-web capture JSONL.

Usage:
  python -I summarize_capture.py <capture.jsonl> [--errors] [--filter TEXT]
      [--target t1] [--body] [--max-body 500] [--json]

Events are joined by requestId: network.request -> network.response -> network.body.
Targets are t1/t2 labels; the mapping is in capture.start / target.attach.
"""

import argparse
import json
import re
import sys

RET_PATTERN = re.compile(r'"(?:ret|errcode|code)"\s*:\s*"?(-?\d+)"?')


def business_ret(body):
    for match in RET_PATTERN.finditer(str(body or "")):
        try:
            value = int(match.group(1))
        except ValueError:
            continue
        if value != 0:
            return match.group(1)
    return ""


def load(path):
    events = []
    with open(path, "r", encoding="utf-8", errors="replace") as handle:
        for number, line in enumerate(handle, 1):
            line = line.strip()
            if not line:
                continue
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                continue
            events.append((number, event))
    return events


def one_line(value, limit):
    text = " ".join(str(value or "").split())
    return text if len(text) <= limit else text[:limit] + "…"


def main():
    parser = argparse.ArgumentParser(description="Summarize platform-web capture")
    parser.add_argument("path")
    parser.add_argument("--errors", action="store_true", help="only failed requests and page errors")
    parser.add_argument("--filter", help="substring match on URL")
    parser.add_argument("--target", help="target label, e.g. t1")
    parser.add_argument("--body", action="store_true", help="include a short response body preview")
    parser.add_argument("--max-body", type=int, default=500)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

    events = load(args.path)
    targets = {}
    start = None
    stop = None
    requests = {}
    order = []
    page_errors = []

    for number, event in events:
        kind = event.get("type")
        target = event.get("target")
        if kind == "capture.start":
            start = event
            for item in event.get("targets") or []:
                targets[item.get("target")] = item
        elif kind == "target.attach":
            targets[target] = {
                "target": target,
                "platform": event.get("platform"),
                "kind": event.get("kind"),
                "url": event.get("url"),
            }
        elif kind == "target.unavailable":
            page_errors.append((number, event))
        elif kind == "network.request":
            request_id = event.get("requestId")
            if request_id not in requests:
                order.append(request_id)
            requests[request_id] = {"request": event, "line": number}
        elif kind == "network.response":
            item = requests.setdefault(event.get("requestId"), {"line": number})
            item["response"] = event
        elif kind == "network.body":
            item = requests.setdefault(event.get("requestId"), {"line": number})
            item["body"] = event
        elif kind == "network.failed":
            item = requests.setdefault(event.get("requestId"), {"line": number})
            item["failed"] = event
            page_errors.append((number, event))
        elif kind in ("exception", "capture.error"):
            page_errors.append((number, event))
        elif kind == "console" and str(event.get("level", "")).lower() in ("error", "warning", "assert"):
            page_errors.append((number, event))
        elif kind == "log" and str(event.get("level", "")).lower() in ("error", "warning"):
            page_errors.append((number, event))
        elif kind == "capture.truncated":
            page_errors.append((number, event))
        elif kind == "capture.stop":
            stop = event

    rows = []
    for request_id in order:
        item = requests.get(request_id) or {}
        request = item.get("request") or {}
        response = item.get("response") or {}
        body = item.get("body") or {}
        failed = item.get("failed") or {}
        url = str(request.get("url", ""))
        target = str(request.get("target", ""))
        if args.target and target != args.target:
            continue
        if args.filter and args.filter.lower() not in url.lower():
            continue
        status = response.get("status", "")
        try:
            bad = int(status) >= 400
        except (TypeError, ValueError):
            bad = False
        biz_ret = business_ret(body.get("body", ""))
        if biz_ret:
            bad = True
        if not item.get("request"):
            bad = True
        if args.errors and not (bad or failed):
            continue
        rows.append({
            "line": item.get("line"),
            "at": request.get("at") or response.get("at") or body.get("at"),
            "target": target,
            "method": request.get("method", ""),
            "url": url,
            "status": status,
            "mime": response.get("mimeType", ""),
            "failed": failed.get("errorText", ""),
            "bizRet": biz_ret,
            "body": body.get("body", "") if args.body else "",
        })

    result = {
        "path": args.path,
        "start": start,
        "stop": stop,
        "targets": list(targets.values()),
        "requests": len(requests),
        "errors": len(page_errors),
        "rows": rows,
        "pageErrors": [
            {
                "line": number,
                "at": event.get("at"),
                "type": event.get("type"),
                "target": event.get("target"),
                "level": event.get("level"),
                "text": event.get("text") or event.get("errorText") or event.get("message") or event.get("reason"),
                "url": event.get("url"),
            }
            for number, event in page_errors
        ],
    }

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0

    print(f"file: {args.path}")
    if start:
        print(f"app: {start.get('appVersion', '')}  started: {start.get('startedAt', '')}")
    if stop:
        print(f"stopped: {stop.get('at', '')}  reason: {stop.get('reason', '')}  "
              f"events: {stop.get('events', '')}  bytes: {stop.get('bytes', '')}")
    if targets:
        print("targets: " + "; ".join(
            f"{item.get('target')}={item.get('platform', '')}/{item.get('kind', '')} {item.get('url', '')}"
            for item in targets.values()
        ))
    print(f"requests: {len(requests)}  page errors: {len(page_errors)}")

    if not args.errors:
        print("")
    if rows:
        print("requests:" if not args.errors else "failed requests:")
        for row in rows:
            print(f"  line {row['line']}  {row['at']}  {row['target']}  "
                  f"{row['method']} {row['status']} {row['mime']}  {row['url']}")
            if row["failed"]:
                print(f"    failed: {row['failed']}")
            if row["bizRet"]:
                print(f"    ret: {row['bizRet']}")
            if row["body"]:
                print(f"    body: {one_line(row['body'], args.max_body)}")

    if page_errors:
        print("")
        print("page errors:")
        for number, event in page_errors:
            text = event.get("text") or event.get("errorText") or event.get("message") or event.get("reason")
            print(f"  line {number}  {event.get('at', '')}  {event.get('type', '')}  "
                  f"{event.get('target', '')}  {one_line(text, 300)}")
    elif not rows and not page_errors:
        print("no matching events")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
