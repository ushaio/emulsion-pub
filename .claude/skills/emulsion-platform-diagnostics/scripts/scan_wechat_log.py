#!/usr/bin/env python3
"""Summarize Emulsion wechat.log without modifying it.

Usage:
  python -I scan_wechat_log.py <wechat.log> [--since "YYYY-MM-DD HH:MM"] [--until ...]
      [--account ID] [--appmsg ID] [--session ID] [--errors] [--json]

The log is JSONL. Times in the log are RFC3339 with an offset (usually +08:00).
Bodies are not logged; only request metadata, ret/status and event fields.
"""

import argparse
import datetime as dt
import json
import sys


def parse_time(value):
    text = str(value or "").strip()
    if not text:
        return None
    try:
        parsed = dt.datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=dt.datetime.now().astimezone().tzinfo)
    return parsed


def parse_bound(value):
    text = str(value or "").strip()
    if not text:
        return None
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            return dt.datetime.strptime(text, fmt).replace(tzinfo=dt.datetime.now().astimezone().tzinfo)
        except ValueError:
            continue
    return parse_time(text)


def detail(event):
    name = event.get("event", "")
    if name == "request.end":
        parts = [f"status={event.get('status')}", f"ret={event.get('ret', '')}"]
        for key in ("errMsg", "apiMessage", "error"):
            if event.get(key):
                parts.append(f"{key}={event[key]}")
        if event.get("path"):
            parts.append(f"path={event['path']}")
        if event.get("sub"):
            parts.append(f"sub={event['sub']}")
        return " ".join(parts)
    if name == "python.end":
        parts = [f"mode={event.get('mode')}", f"exit={event.get('exitCode')}"]
        for key in ("error", "cancellation"):
            if event.get(key):
                parts.append(f"{key}={event[key]}")
        return " ".join(parts)
    if name == "draft.end":
        return f"success={event.get('success')} error={event.get('error')}"
    if name == "publish.state":
        return f"state={event.get('state')} stage={event.get('stage')} message={event.get('message')}"
    if name == "publish.probe":
        parts = [f"step={event.get('step')}", f"dialog={event.get('dialog')}"]
        for key in ("pagePath", "failure", "error", "action"):
            if event.get(key):
                parts.append(f"{key}={event[key]}")
        return " ".join(parts)
    if name == "publish.rejected":
        return str(event.get("error", ""))
    if name == "request.start":
        parts = [f"requestId={event.get('requestId')}", f"{event.get('method', '')} {event.get('path', '')}"]
        if event.get("sub"):
            parts.append(f"sub={event['sub']}")
        return " ".join(parts)
    return json.dumps({k: event.get(k) for k in ("message", "error") if event.get(k)}, ensure_ascii=False)


def is_error(event):
    name = event.get("event", "")
    if name == "request.end":
        status = event.get("status")
        ret = str(event.get("ret", "") or "")
        return (
            (isinstance(status, int) and status != 200)
            or (ret not in ("", "0"))
            or bool(event.get("error"))
        )
    if name == "python.end":
        return event.get("exitCode") not in (0, None) or bool(event.get("error"))
    if name == "draft.end":
        return event.get("success") is False
    if name == "publish.state":
        return event.get("state") in ("failed", "canceled", "timeout")
    if name == "publish.probe":
        return bool(event.get("failure") or event.get("error"))
    if name in ("publish.rejected", "capture.error"):
        return True
    return False


def main():
    parser = argparse.ArgumentParser(description="Summarize wechat.log")
    parser.add_argument("path")
    parser.add_argument("--since")
    parser.add_argument("--until")
    parser.add_argument("--account")
    parser.add_argument("--appmsg")
    parser.add_argument("--session")
    parser.add_argument("--errors", action="store_true", help="only print errors")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    since = parse_bound(args.since)
    until = parse_bound(args.until)
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

    events = []
    with open(args.path, "r", encoding="utf-8", errors="replace") as handle:
        for number, line in enumerate(handle, 1):
            line = line.strip()
            if not line:
                continue
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                continue
            at = parse_time(event.get("time"))
            if since and (at is None or at < since):
                continue
            if until and (at is None or at > until):
                continue
            if args.account and str(event.get("accountId", "")) != args.account:
                continue
            if args.appmsg and str(event.get("appMsgId", "")) != args.appmsg:
                continue
            if args.session and str(event.get("sessionId", "")) != args.session:
                continue
            events.append((number, event))

    errors = [(number, event) for number, event in events if is_error(event)]
    sessions = {}
    operations = {}
    for _, event in events:
        sessions[event.get("sessionId", "")] = True
        operations[event.get("operation", "")] = operations.get(event.get("operation", ""), 0) + 1
    times = [event.get("time") for _, event in events if event.get("time")]

    result = {
        "path": args.path,
        "events": len(events),
        "errors": len(errors),
        "timeRange": {"first": times[0] if times else None, "last": times[-1] if times else None},
        "sessions": len(sessions),
        "operations": operations,
        "errorList": [
            {
                "line": number,
                "time": event.get("time"),
                "operation": event.get("operation"),
                "sessionId": event.get("sessionId"),
                "appMsgId": event.get("appMsgId"),
                "event": event.get("event"),
                "detail": detail(event),
            }
            for number, event in errors
        ],
    }

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0

    print(f"file: {args.path}")
    print(f"events: {len(events)}  errors: {len(errors)}  sessions: {len(sessions)}")
    if times:
        print(f"time: {times[0]}  ->  {times[-1]}")
    if operations:
        print("operations: " + ", ".join(f"{k or '(none)'}={v}" for k, v in sorted(operations.items())))
    if not args.errors:
        print("")
    if errors:
        print("errors:")
        for number, event in errors:
            print(f"  line {number}  {event.get('time', '')}  "
                  f"session={event.get('sessionId', '')}  appMsgId={event.get('appMsgId', '')}  "
                  f"{event.get('event', '')}  {detail(event)}")
    elif not args.errors:
        print("no errors matched")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
