# Challenge Engineer

| Page | What it is for |
|---|---|
| `/` | Public site: rules, challenges, score, sign-up |
| `/match` | Match clock, judge screen and winner reveal. Works on a phone or laptop. |
| `/admin` | Your page: challengers and results. Needs the admin key. |

Run it with `node server.js` (Node 20 or newer, nothing to install). Run the checks with `npm test`.

Challenges and forfeits are in `public/problems.js`. Filming advice is in `PLAYBOOK.md` and `LAUNCH.md`.

## Putting it on Vercel with a Google Sheet

Vercel has no permanent disk, so sign-ups and results are saved in a Google Sheet.

1. Make a new, blank Google Sheet. Keep it private: it will hold people's contact details.
2. In the sheet, open **Extensions > Apps Script**. Replace everything there with the contents of `google-sheet.gs`.
3. Change `CHANGE-ME` to a long random password (16 characters or more) and save.
4. Choose **Deploy > New deployment**, type **Web app**. Set **Execute as** to **Me** and **Who has access** to **Anyone**. Deploy and allow the permissions. "Anyone" only means Vercel can reach the script; without the password it refuses.
5. Copy the web app address. It ends in `/exec`.
6. In Vercel, open the project's **Settings > Environment Variables** and add the settings below, then redeploy.

| Setting | Value |
|---|---|
| `SHEET_URL` | The web app address from step 5. |
| `SHEET_SECRET` | The password from step 3. |
| `ADMIN_KEY` | A different long random password, 16 characters or more. It opens `/admin`. `ADMIN_KEY1` works too, and wins if both are set. |

The two tabs are created by themselves on first use. You can read them and delete rows, but do not move or rename the columns. If you change the script later, use **Deploy > Manage deployments > Edit > New version**, which keeps the same address.

## Putting it on another host

It needs a host that runs Node or Docker **and keeps files on a permanent disk**. A static host such as GitHub Pages cannot save sign-ups, and a host without a permanent disk will delete them on every restart. Run only one copy of the server.

Set these on the host:

| Setting | Value |
|---|---|
| `ADMIN_KEY` | A long random password, 16 characters or more. Never share it. |
| `DATA_DIR` | The folder of the permanent disk, for example `/data`. The app must be allowed to write there. |
| `SITE_URL` | The full address, for example `https://example.com`. Makes link previews work. |
| `TRUST_PROXY` | `1` if the host puts a proxy in front, as most do. Leave it out if visitors connect directly, or limits can be dodged. |

`PORT` is normally set by the host. The health check address is `/api/health`.

After it is online: open `/admin` with your key, send one test challenge, restart the app, and check the challenge is still there. Then delete it.

## Backups and privacy

With a Google Sheet, everything is in the sheet: use **File > Make a copy** for backups and never share it publicly. Otherwise everything is in `DATA_DIR`: `challengers.json` and `results.json`. Copy them somewhere safe every week. They contain people's contact details, so never put them on GitHub (`.gitignore` already blocks `data/`). If someone asks to be removed, use Delete on the admin page.
