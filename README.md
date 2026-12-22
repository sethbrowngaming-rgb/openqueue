# OpenQueue

A social media scheduler that runs on your own PC, with no limit on how many posts you can schedule.

Write one post, attach a video, pick the networks, pick a time. OpenQueue uploads it to YouTube, Instagram, TikTok, Facebook and Threads when the time comes, then shows how each post performed.

**What "no limit" means.** OpenQueue never caps your posts. The networks still have their own rules (listed under each network below), such as YouTube's daily upload quota and Facebook's cap of 30 Reels a day through the API and TikTok keeping new apps private until they pass an audit.

**The one trade-off.** Posts go out only while OpenQueue is running on a PC that is awake and online. If it was closed at post time, it posts the missed items when you reopen it (within a window you set), or holds them for you to decide.

## Start it

1. Install Node.js 22 or newer (the LTS version from https://nodejs.org).
2. Unzip this folder anywhere.
3. Double-click `start.bat` (Windows) or run `./start.sh` (Mac or Linux). Your browser opens OpenQueue at http://localhost:3939.
4. Keep the black console window open. Closing it stops OpenQueue.

No `npm install` is needed. There are no dependencies.

## Try it before connecting anything

Open **Settings**, turn on **Test mode**, and save. Make a post, schedule it a minute ahead and watch it go through the whole process. Nothing is sent to any network. Turn Test mode off when you are ready.

## Connect your networks

Each network needs a free developer app, because that is how any scheduler is allowed to post for you. Do the networks one at a time. Their dashboards change often, so if a screen has moved, search for the name of the setting.

### Facebook, Instagram and Threads (Meta)

These work on your own accounts without Meta's app review, as long as you are an admin of the app.

**Facebook Page and Instagram**

1. Your Instagram account must be a Professional account (Business or Creator) linked to your Facebook Page.
2. Go to https://developers.facebook.com, create an app (type Business), and add yourself as an admin.
3. Open the Graph API Explorer. Pick your app and generate a user token with these permissions: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`, `business_management`.
4. Exchange it for a long-lived token (the Access Token Debugger has an "Extend Access Token" button).
5. In the Explorer, call `me/accounts` with the long-lived token. Copy your Page's `id` and `access_token`. A Page token made this way does not expire.
6. Call `PAGE_ID?fields=instagram_business_account` to get your Instagram account ID.
7. In OpenQueue Settings, put the Page ID and Page token under Facebook. Put the Instagram account ID and the same Page token under Instagram. Press **Test connection** on each.

**Threads**

1. In the same Meta app, add the Threads use case and add your Threads account as a Threads tester. Accept the invite in the Threads app.
2. Generate a Threads user access token from the app dashboard, and find your Threads user ID (`GET https://graph.threads.net/v1.0/me?fields=id,username`).
3. Paste both into Settings under Threads.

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

1. Go to https://developers.tiktok.com, create an app, and add the **Login Kit** and **Content Posting API** products. Request the scopes `user.info.basic`, `video.publish`, `video.upload` and `video.list`.
2. TikTok only accepts **https** redirect addresses. Set up the Public link below first, then add `https://YOUR-PUBLIC-ADDRESS/oauth/tiktok/callback` as the redirect URI in the TikTok app. OpenQueue shows the exact address on its Settings page.
3. Paste the client key and secret into Settings under TikTok, press **Save**, then **Connect TikTok**.

TikTok's rules to know: until TikTok approves your app in its audit, every post is forced to **Only me**. OpenQueue detects this and uses the audience TikTok allows. Submit the app for audit from the TikTok developer portal to post publicly.

### Twitch

Twitch has no API for posting to it, so it is not included.

## Public link (for Threads, Instagram images and TikTok sign-in)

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

## Your data

Everything is in the `data` folder next to the app: `db.json` (posts, settings, **your keys in plain text**) and `media` (uploaded files). A backup of `db.json` is kept for the last 7 days. Don't email or upload the `data` folder, and don't commit it to GitHub. The included `.gitignore` already skips it.

## Optional Copyleaks check

Under Settings you can add a Copyleaks email and API key. The composer then gets a **Check with Copyleaks** button that scores a caption as AI-written or human-written, and you can choose to hold posts that score above a limit. It needs captions of 255 characters or more. This part was written from Copyleaks' documentation and has only been tested against a simulated server, so try it on a sample caption first.

## What was tested

`npm test` runs the whole app against simulated YouTube, Instagram, Facebook, Threads, TikTok and Copyleaks servers: uploading, scheduling, publishing to all five, retries, a bad token, a crash during upload, missed posts, test mode, analytics, and the security checks. All of it passes. It has not been run against real accounts, so expect to adjust a field or two the first time each network goes live, and use Test connection after pasting each set of keys.
