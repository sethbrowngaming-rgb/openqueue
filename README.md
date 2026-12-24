# OpenQueue

A social media scheduler with no limit on how many posts you can schedule. Run it on your own PC, or put it on the web so it works from any device and posts while your PC is off.

Write one post, attach a video, pick the networks, pick a time. OpenQueue uploads it to YouTube, Instagram, TikTok, Facebook and Threads when the time comes, then shows how each post performed.

**What "no limit" means.** OpenQueue never caps your posts. The networks still have their own rules (listed under each network below), such as YouTube's daily upload quota, Facebook's cap of 30 API-posted Reels a day, and TikTok keeping new apps private until they pass an audit.

**The one trade-off on a PC.** Posts go out only while OpenQueue is running on a PC that is awake and online. If it was closed at post time, it posts the missed items when you reopen it (within a window you set), or holds them for you to decide. Running it on the web (below) removes that trade-off, for a small monthly cost.

## Start it

1. Install Node.js 22 or newer (the LTS version from https://nodejs.org).
2. Get the app: either download the zip and unzip it anywhere, or, with Git installed, run `git clone https://github.com/sethbrowngaming-rgb/openqueue.git`.
3. Double-click `start.bat` (Windows) or run `./start.sh` (Mac or Linux). Your browser opens OpenQueue at http://localhost:3939.
4. Keep the black console window open. Closing it stops OpenQueue.

No `npm install` is needed. There are no dependencies.

**On another computer.** Do the same steps there. Your network keys and posts are not in GitHub on purpose, because they live in the `data` folder, which is git-ignored. On the new computer you can either connect the networks again under Settings, or copy the whole `data` folder from the old PC (treat it as private, it holds your keys in plain text). Posts only go out from the computer that is running OpenQueue, so run it on one computer at a time. Free tunnel addresses and the TikTok and Google sign-in return addresses are per setup, so repeat the Public link steps on the new computer.

## Run it on the web (hosted mode)

Hosted mode runs OpenQueue on a server instead of your PC. You open it from any browser, sign in with a password, and posts go out even when your PC is off. No download, no tunnel: the server's own https address does the tunnel's job, and it stays the same.

**What it costs.** It has to be a server that stays awake and keeps its files. On Render that is the $7/month Starter instance plus a disk at $0.25 per GB per month (the setup asks for 5 GB, about $1.25). Render's free instances sleep after 15 minutes without a visit and lose their files when they restart, so they cannot run a scheduler. Prices change, so check https://render.com/pricing.

**What you trade.** Your network keys and your videos live on that server's disk, not only on your PC. Protect it with a long, unique password. Anyone who has the password can post to your accounts.

**Deploy it on Render**

1. Make a free account at https://render.com and add a payment card. You have to do this yourself.
2. Press this button, or open https://render.com/deploy?repo=https://github.com/sethbrowngaming-rgb/openqueue :

   [![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/sethbrowngaming-rgb/openqueue)

3. Render shows the service it is about to create (one web service and one 5 GB disk) and asks for **OQ_PASSWORD**. Type a password of at least 12 characters. Use something you do not use anywhere else, since the login page is on the public internet. Approve the deploy.
4. Wait until the service says **Live**, then open the `https://openqueue-....onrender.com` address at the top of its page. Sign in with your password.
5. Go to **Settings**. Every network card now shows an https redirect address that starts with your server's address. Add those in each developer portal the same way the setup guide describes, then press **Connect**. There is no tunnel to run and nothing to update when it restarts.

If the repo is private, Render's GitHub App has to be installed on it first, or the button cannot read it.

**Day to day**

- Sign in from any device. **Sign out** is in the top bar. Five wrong passwords from one place lock that place out for 15 minutes. Changing `OQ_PASSWORD` in Render signs every device out.
- Big videos upload in 16 MB pieces, because the host's front door can refuse one huge request. A dropped connection retries each piece.
- **To update OpenQueue:** in Render, open the service, press **Manual Deploy**, then **Deploy latest commit**. The server restarts briefly. Posts that came due during the restart go out afterwards, within the catch-up window in Settings.
- Run only one copy. A service with a disk cannot be scaled to several copies.
- The Claude connector (`mcp.js`) works with the PC version only. It has no way to sign in to a hosted server yet.

**Other hosts.** The `Dockerfile` runs on any Docker host (a VPS, Fly.io, Railway). Set these environment variables and give `OQ_DATA` a disk that survives restarts:

| Setting | What it does |
|---|---|
| `OQ_HOSTED=1` | Turns hosted mode on. Already set in the Dockerfile. |
| `OQ_PASSWORD` | The login password, 12 or more characters. The server refuses to start without it. |
| `OQ_PUBLIC_URL` | The server's own https address. Render fills this in for you. Elsewhere, set it. |
| `OQ_DATA` | Folder for the database and videos. Put it on a persistent disk. |
| `PORT` | The port to listen on. Most hosts set it. |
| `OQ_SESSION_SECRET` | Optional extra secret mixed into the login cookie. |

Put it behind https. The login cookie is marked secure when the public address starts with `https`.

## Try it before connecting anything

Open **Settings**, turn on **Test mode**, and save. Make a post, schedule it a minute ahead and watch it go through the whole process. Nothing is sent to any network. Turn Test mode off when you are ready.

## Connect your networks

**Prefer a step-by-step walkthrough?** Open the setup guide: it is built into OpenQueue (Settings, then *Open the setup guide*) and is also on the web at https://sethbrowngaming-rgb.github.io/openqueue/setup.html, so you can read it on your phone while you work.

Each network needs a free developer app, because that is how any scheduler is allowed to post for you. Do the networks one at a time. Their dashboards change often, so if a screen has moved, search for the name of the setting.

### Facebook, Instagram and Threads (Meta)

These work on your own accounts without Meta's app review, as long as you are an admin of the app.

You set the app up once. After that, connecting is a sign-in window, the same as the Google one: press **Connect**, sign in, and OpenQueue fetches the tokens and IDs itself. Nothing to copy out of the Graph API Explorer.

**Facebook Page and Instagram (one sign-in)**

1. Your Instagram account must be a Professional account (Business or Creator) linked to your Facebook Page.
2. Go to https://developers.facebook.com, create an app (type Business), and add yourself as an admin. Add the **Facebook Login** product or use case.
3. In the app's **Settings, Basic**, copy the **App ID** and **App secret**. Paste them into OpenQueue Settings, on the Facebook card, and press **Save**.
4. In the Meta app, under **Facebook Login, Settings**, add the address shown on the Facebook card to **Valid OAuth Redirect URIs** and save. While the app is in Development mode, Meta normally allows a `localhost` address like this one. If Meta refuses it, add the second (tunnel) address shown on the card as well and use **Connect through the tunnel**.
5. Press **Connect Facebook + Instagram**. Sign in, choose your Page and Instagram account, and allow every permission. If you have several Pages, OpenQueue asks which one to use.
6. OpenQueue fills in the Page ID, a long-lived Page token and the Instagram account ID for you. A Page token made this way does not expire. Press **Test connection** on both cards.

If you would rather paste keys by hand, open **Paste the keys by hand instead** on the card. The old route (Graph API Explorer, `me/accounts`) still works.

**Threads (one sign-in)**

1. In the same Meta app, add the **Access the Threads API** use case, and add your Threads account as a Threads tester. Accept the invite in the Threads app.
2. Open **Use cases, Customize, Settings** for Threads. Copy the **Threads App ID** and **Threads App secret** (they differ from the main app's). Paste them into the Threads card in OpenQueue and press **Save**.
3. In that same Threads settings page, add the address shown on the Threads card under **Redirect Callback URLs**. Threads is picky about addresses and may want an https one, so fill in the **Public link** below first and OpenQueue will show you the tunnel address.
4. Press **Connect Threads** and approve. OpenQueue stores a 60-day token and your numeric Threads ID.

Threads tokens last 60 days. OpenQueue refreshes yours monthly while it runs, so open it at least once a month.

Threads and Instagram images fetch the file from a web address, so you also need the **Public link** below.

### YouTube

1. Go to https://console.cloud.google.com, create a project, and enable **YouTube Data API v3**.
2. Set up the OAuth consent screen as External. **Publish the app** (set it to "In production"). While it stays in "Testing", Google makes your sign-in expire after 7 days. You will see an "unverified app" warning when you sign in. For your own channel, continue past it.
3. Create credentials, **OAuth client ID**, type **Web application**. Add `http://localhost:3939/oauth/google/callback` as an authorized redirect URI.
4. Paste the client ID and secret into OpenQueue Settings under YouTube, press **Save**, then **Connect YouTube** and sign in.

YouTube's rules to know:

- The default quota is 100 uploads a day (uploads now have their own bucket, separate from the 10,000 units other calls share). Older guides say about 6 a day. Check the Quotas page in your Google Cloud project if you hit a limit.
- Videos uploaded by an API project that has not passed Google's audit are locked to **private**. To make them public, fill in Google's "YouTube API Services Audit and Quota Extension" form. The same form is where you ask for more quota.
- Short vertical videos of 3 minutes or less become Shorts. OpenQueue adds `#Shorts` to the description for you (you can turn that off in Settings).

### TikTok

1. Go to https://developers.tiktok.com, create an app, and add the **Login Kit** and **Content Posting API** products. Request the scopes `user.info.basic`, `video.publish` and `video.list`.
2. TikTok only accepts **https** redirect addresses. Set up the Public link below first, then add `https://YOUR-PUBLIC-ADDRESS/oauth/tiktok/callback` as the redirect URI in the TikTok app. OpenQueue shows the exact address on its Settings page.
3. Paste the client key and secret into Settings under TikTok, press **Save**, then **Connect TikTok**.

TikTok's rules to know: until TikTok approves your app in its audit, every post is forced to **Only me**. OpenQueue detects this and uses the audience TikTok allows. Submit the app for audit from the TikTok developer portal to post publicly.

### Twitch

Twitch has no API for posting to it, so it is not included.

## Public link (for Threads, Instagram images, and the TikTok and Threads sign-ins)

*Running it on the web? Skip this section. The server's own address is the public link.*

Threads and Instagram images download the file from a web address. To allow that, run a free tunnel while OpenQueue runs:

```
cloudflared tunnel --url http://localhost:3939
```

It prints an address ending in `trycloudflare.com`. Paste it into **Settings > Public address**. That address changes every time you restart the tunnel.

Through the tunnel, only the files for your posts and the sign-in return pages are reachable. The OpenQueue pages and settings answer only on your own PC.

## Everyday use

- **Calendar** shows everything by month or week. Drag a post to another day to move it, and keep the time.
- **New post**: add a video or image, write the caption, tick the networks, pick the time. Each network has its own box if you want a different caption, plus the YouTube title, tags, TikTok audience and so on.
- **Post now** sends it right away. A time in the past also means right away.
- If a network fails, OpenQueue tries again (2 minutes later, then 10). Bad keys and rejected files are not retried, so they don't spam. Open the post to see the error, fix it, and press **Retry failed networks**.
- If OpenQueue closed in the middle of an upload, that network is marked failed instead of being retried on its own. Check the network, then retry if it did not post. This avoids posting the same video twice.
- **Analytics** pulls views, likes, comments and shares from each network a few times a day, and has a Refresh button.

## Use it from Claude (optional)

`mcp.js` lets a Claude chat on the same PC schedule posts in OpenQueue: "post this video to TikTok and YouTube tomorrow at 6 pm." It talks only to OpenQueue's own local address, so your network keys and tokens stay inside OpenQueue and Claude never sees them. It needs no installs.

**Set it up (Claude desktop app, Windows or Mac):**

1. Start OpenQueue as usual.
2. In the Claude desktop app, open **Settings**, then **Developer**, then **Edit Config**. That opens `claude_desktop_config.json` (on Windows it lives at `%APPDATA%\Claude\claude_desktop_config.json`).
3. Add OpenQueue under `mcpServers`, using the full path to `mcp.js` on this computer. On Windows, double every backslash:

   ```json
   {
     "mcpServers": {
       "openqueue": {
         "command": "node",
         "args": ["C:\\Users\\YOU\\openqueue\\mcp.js"]
       }
     }
   }
   ```

   If the file already lists other servers, add the `openqueue` entry next to them with a comma between. If OpenQueue runs on another port, add `"env": { "OPENQUEUE_URL": "http://localhost:4000" }`.
4. Quit the Claude desktop app completely and open it again. `openqueue` should show as running under Settings, Developer.
5. In a chat, try: "Check OpenQueue's status." Then: "Schedule C:\Users\YOU\Videos\clip.mp4 to TikTok and Threads tomorrow at 6 pm with the caption ..."

If Claude can't find `node`, put the full path to `node.exe` in `command`. If the server doesn't show up, look at the logs in `%APPDATA%\Claude\logs`.

**What Claude can do through it:** check status, list posts, add a video or image from a file on this PC, create drafts, schedule or reschedule, take a post back to a draft, retry failed networks, and read analytics. It saves a draft unless you give it a time, and it refuses times in the past. Posting right now (`publish_now`) only works when you've told it to in the chat. The same rules as always apply: OpenQueue posts only while it is running and the PC is awake, and Threads posts and Instagram pictures need a running tunnel (Instagram videos upload straight from your PC and don't).

It works from chats in the desktop app on that PC. Chats on a phone or the web can use it only when they are linked to that PC through the desktop app, and never when the PC is off.

**Claude Code instead of the desktop app:** run `claude mcp add openqueue --scope user -- node C:\Users\YOU\openqueue\mcp.js` (use the real path, and add `--env OPENQUEUE_URL=http://localhost:4000` before the `--` if you changed the port). There is a full walkthrough for having Claude Code write an article, make a short video, and schedule it here with the article's link in the caption: [`docs/workflow.html`](docs/workflow.html), also at `/workflow` inside the app, with a copy-and-edit template in [`docs/article-to-video-template.md`](docs/article-to-video-template.md). The connector can mark a video as AI-made on YouTube and TikTok (`contains_ai_content`).

## Your data

*On a hosted server, this folder is the disk mounted at `OQ_DATA` (`/data` on Render). It holds your keys too, so treat the server like a safe.*

Everything is in the `data` folder next to the app: `db.json` (posts, settings, **your keys in plain text**) and `media` (uploaded files). A backup of `db.json` is kept for the last 7 days. Don't email or upload the `data` folder, and don't commit it to GitHub. The included `.gitignore` already skips it.

## Optional Copyleaks check

Under Settings you can add a Copyleaks email and API key. The composer then gets a **Check with Copyleaks** button that scores a caption as AI-written or human-written, and you can choose to hold posts that score above a limit. It needs captions of 255 characters or more. This part was written from Copyleaks' documentation and has only been tested against a simulated server, so try it on a sample caption first.

## What was tested

`npm test` also starts the app in hosted mode and checks that nothing is reachable without the password, the wrong-password lockout, the login cookie, uploads in pieces, and that every sign-in address becomes the server's https address. The Dockerfile and `render.yaml` have not been run on a real Render account or built into an image here, so the first deploy is the real test.

`npm test` runs the whole app against simulated YouTube, Instagram, Facebook, Threads, TikTok and Copyleaks servers: uploading, scheduling, publishing to all five, the Facebook, Instagram and Threads sign-in buttons, retries, a bad token, a crash during upload, missed posts, test mode, analytics, and the security checks. All of it passes. The Claude connector has its own test (`npm run test:mcp`) that talks to it the way Claude does, against OpenQueue in test mode. Neither has been run against real accounts or inside the real Claude desktop app, so expect to adjust a field or two the first time each network goes live, and use Test connection after pasting each set of keys.
