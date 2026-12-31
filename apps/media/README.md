# Media site

https://media.lakesidegames.net shows the studio's reels, what is scheduled, and how posts did on TikTok, Instagram and YouTube.

- `site/index.html` is the whole page. It reads `data.json` and changes nothing.
- `build.py` collects from Buffer every 15 minutes and keeps one set of totals a day in `/var/lib/lakeside-media/history.json`. That history exists nowhere else.
- `deploy/install.sh` puts both in place. Run it on the EU host after changing anything here.

Who gets in: admins, moderators, junior developers, and accounts whose `users.opsRole` is `creator`. A creator's sign-in opens this site and nothing in ops (`apps/web/ops-staff-role.js`).

Tests: `cd apps/media && python3 -B -m unittest test_build`
