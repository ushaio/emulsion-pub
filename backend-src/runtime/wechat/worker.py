import json
import re
import sys
import time


def read_profile(page, expected):
    def field(pattern):
        match = re.search(pattern, page, re.I)
        return match[1].strip() if match else ""

    token = field(r"""\bt\s*:\s*["']([^"']+)["']""")
    user = field(r"""\buser_name\s*:\s*["']([^"']+)["']""")
    if not token or not user:
        raise ValueError("微信后台首页未返回可确认的账号信息，请在打开的后台核对当前账号")
    if expected and user != expected:
        raise ValueError("后台当前账号与所选公众号不一致，请核对账号")
    return {
        "token": token,
        "userName": user,
        "nickName": field(r"""\bnick_name\s*:\s*["']([^"']*)["']"""),
        "avatarUrl": field(r"""(?:headimgurl|head_img|headimg|round_head_img)\s*[:=]\s*["']([^"']+)["']""").replace(r"\/", "/"),
        "ticket": field(r"""\bticket\s*:\s*["']([0-9a-z]{16,})["']"""),
        "svrTime": int(field(r"""\bsvr_time\s*:\s*["']?(\d{9,12})""") or 0),
    }


def run(mode, expected, current, host, sleep=time.sleep, draft_id="", skip_identity=False):
    # 账号身份校验是一个独立步骤：Go 侧把 skipIdentity 传进来时只跳过这一步，
    # 会话与后续建草稿/发表流程继续执行（实现不删除，恢复时不再传这个参数即可）。
    if not skip_identity and (not expected or current != expected):
        raise ValueError("后台当前账号与所选公众号不一致，请核对账号")
    if mode == "draft":
        return host("draft")
    if mode != "publish":
        raise ValueError("未知公众号操作")
    host("ready")
    draft = draft_id or host("draft")
    host("open")
    first = host("start")
    if not first["official"] or not first["clicked"]:
        raise ValueError("微信编辑器未能发起这篇草稿的发布确认")
    waiting = "发布请求已提交，正在等待微信返回确认码或发布结果"
    host("progress", state="publishing", message=waiting)
    step = "confirm"
    while True:
        probe = host(step)
        if probe.get("official"):
            if probe.get("failure"):
                raise ValueError(probe["failure"])
            if probe.get("published"):
                return draft
            if probe.get("clicked") or probe.get("qr"):
                step = "observe"
            if probe.get("scanned"):
                waiting = "微信已识别扫码，正在等待手机确认和发布结果"
            elif probe.get("qr"):
                waiting = "正在等待微信返回发布结果"
            if probe.get("qr"):
                host("progress", state="scanning", message="请用管理员微信扫描上方二维码，在手机上确认发布")
            else:
                host("progress", state="publishing", message=waiting)
        else:
            host("progress", state="publishing", message=waiting)
        sleep(0.75)


def send(message):
    print(json.dumps(message, ensure_ascii=True), flush=True)


def call_host(action, **kwargs):
    send({"action": action, **kwargs})
    return json.loads(input())


def main():
    params = json.loads(input())
    if params["mode"] == "profile":
        result = read_profile(params["page"], params.get("expected", ""))
    else:
        result = run(
            params["mode"],
            params["expected"],
            params["current"],
            call_host,
            draft_id=params["draftId"],
            skip_identity=params.get("skipIdentity") == "1",
        )
    send({"action": "done", "result": result})


if __name__ == "__main__":
    try:
        main()
    except ValueError as exc:
        send({"action": "error", "message": str(exc)})
