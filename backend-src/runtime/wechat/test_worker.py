import unittest
from unittest.mock import Mock

from worker import read_profile, run


class WechatWorkflowTest(unittest.TestCase):
    def test_account_profile(self):
        page = """{ticket:'abcdefghijklmnop', t:'fresh', user_name:'account', nick_name:'公众号', svr_time:1700000000}"""
        profile = read_profile(page, "account")
        self.assertEqual((profile["token"], profile["ticket"], profile["nickName"], profile["svrTime"]),
                         ("fresh", "abcdefghijklmnop", "公众号", 1700000000))
        with self.assertRaisesRegex(ValueError, "不一致"):
            read_profile(page, "other")
        with self.assertRaisesRegex(ValueError, "未返回"):
            read_profile("{t:'fresh'}", "")

    def test_draft_only(self):
        host = Mock(side_effect=["draft-1"])
        self.assertEqual(run("draft", "acct", "acct", host), "draft-1")
        self.assertEqual([call.args[0] for call in host.call_args_list], ["draft"])

    def test_account_mismatch_stops_before_writing(self):
        host = Mock()
        with self.assertRaisesRegex(ValueError, "不一致"):
            run("publish", "first", "other", host)
        host.assert_not_called()

    def test_identity_check_can_be_skipped_without_removing_it(self):
        host = Mock(side_effect=["draft-1"])
        self.assertEqual(run("draft", "expected", "other", host, skip_identity=True), "draft-1")
        self.assertEqual([call.args[0] for call in host.call_args_list], ["draft"])

    def test_confirmation_then_receipt(self):
        calls = []
        probes = iter([{"official": True, "qr": True}, {"official": True, "scanned": True},
                       {"official": True, "published": True}])

        def host(action, **args):
            calls.append((action, args))
            if action == "draft":
                return "draft-2"
            if action == "start":
                return {"official": True, "clicked": True}
            if action in ("confirm", "observe"):
                return next(probes)

        self.assertEqual(run("publish", "acct", "acct", host, sleep=lambda _: None), "draft-2")
        actions = [action for action, _ in calls]
        self.assertEqual(actions.count("draft"), 1)
        self.assertEqual(actions.count("start"), 1)
        self.assertEqual(actions.count("confirm"), 1)
        self.assertEqual(actions.count("observe"), 2)
        states = [args["state"] for action, args in calls if action == "progress"]
        self.assertIn("scanning", states)
        self.assertEqual(states[-1], "publishing")

    def test_platform_rejection_is_terminal(self):
        host = Mock(side_effect=[None, "draft-1", None, {"official": True, "clicked": True},
                                 None, {"official": True, "failure": "管理员取消发表"}])
        with self.assertRaisesRegex(ValueError, "管理员取消"):
            run("publish", "acct", "acct", host)

    def test_publish_existing_draft_skips_creation(self):
        host = Mock(side_effect=[None, None, {"official": True, "clicked": True},
                                 None, {"official": True, "published": True}])
        self.assertEqual(run("publish", "one", "one", host, draft_id="123"), "123")
        self.assertEqual([call.args[0] for call in host.call_args_list],
                         ["ready", "open", "start", "progress", "confirm"])
