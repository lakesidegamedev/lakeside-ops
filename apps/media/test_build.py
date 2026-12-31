import unittest

import build


def post(**more):
    return {"id": "p1", "channelService": "tiktok", "status": "sent", "sentAt": "2026-12-30T02:00:00Z", "text": "Three names. One person.", "metrics": [{"type": "views", "value": 9}, {"type": "reach", "value": None}], **more}


REELS = [{"id": "r51-door", "title": "Three names", "caption": ""}, {"id": "r09-tie", "title": "269 to 269", "caption": ""}]


class Build(unittest.TestCase):
    def test_a_post_finds_its_reel(self):
        self.assertEqual(build.which_reel(post(), REELS, [], {}), "r51-door")
        self.assertEqual(build.which_reel(post(text="269 to 269. A tie"), REELS, [], {}), "r09-tie")
        self.assertEqual(build.which_reel(post(text="New words"), REELS, [{"reel": "r09-tie", "place": "tiktok", "text": "New words"}], {}), "r09-tie")
        self.assertEqual(build.which_reel(post(text="New words"), REELS, [{"reel": "r09-tie", "place": "youtube", "text": "New words"}], {}), "")
        self.assertEqual(build.which_reel(post(text="Reworded"), REELS, [{"reel": "r09-tie", "place": "tiktok", "text": "Old", "post": "p1"}], {}), "r09-tie")
        self.assertEqual(build.which_reel(post(), REELS, [], {"p1": "r09-tie"}), "r09-tie")

    def test_totals_count_only_what_is_out(self):
        rows = [build.shape(post(), ""), build.shape(post(id="p2", status="scheduled", metrics=[]), "")]
        self.assertEqual(build.totals(rows)["tiktok"]["posts"], 1)
        self.assertEqual(build.totals(rows)["tiktok"]["views"], 9)
        self.assertEqual(build.totals(rows)["tiktok"]["reach"], 0)

    def test_today_is_replaced_and_yesterday_kept(self):
        rows = [build.shape(post(), "")]
        history = build.remember({"2026-12-29": {"places": {}, "views": {}}}, rows, "2026-12-30")
        build.remember(history, [build.shape(post(metrics=[{"type": "views", "value": 12}]), "")], "2026-12-30")
        self.assertEqual((sorted(history), history["2026-12-30"]["views"]), (["2026-12-29", "2026-12-30"], {"p1": 12}))

    def test_every_page_is_read(self):
        class Pages(build.Buffer):
            def __init__(self):
                self.asked = []

            def __call__(self, tool, args):
                self.asked.append(args.get("after"))
                return {"edges": [{"node": {"id": str(len(self.asked))}}], "pageInfo": {"hasNextPage": len(self.asked) < 3, "endCursor": f"c{len(self.asked)}"}}

        pages = Pages()
        self.assertEqual(([one["id"] for one in pages.posts("o", ["sent"])], pages.asked), (["1", "2", "3"], [None, "c1", "c2"]))


if __name__ == "__main__":
    unittest.main()
