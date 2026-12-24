# Article to video to post (template)

Edit the lines marked CHANGE ME, then save this file as CLAUDE.md in the folder of your articles repo.

## SETTINGS

- Topic area: CHANGE ME (for example "indie game development news")
- Articles repo: CHANGE ME (your-github-name/your-articles-repo), branch main
- How the articles are published: CHANGE ME (for example "GitHub Pages, address is https://your-github-name.github.io/your-articles-repo/<file>")
- Git author name: CHANGE ME
- Git author email: CHANGE ME (use the email on your GitHub account)
- Post to these networks: YouTube, Instagram, TikTok (only networks that show as connected in OpenQueue)

## RULES THAT ALWAYS APPLY

- Work in my local clone of the articles repo. Save drafts in `drafts/<slug>/` and move them into place only after I confirm.
- Never read, print, copy, or ask me for any API key, token, or password. Network keys live only inside OpenQueue's Settings page.
- Post only through the `openqueue` connector. Never by browser automation or by calling a network directly.
- Never call `publish_now` unless I say "post it now" in this session. Schedule posts instead.
- Do not push and do not schedule anything until I confirm at the CONFIRMATION GATE.

## TRIGGER

When I say "write an article", run the whole WORKFLOW without asking me for the topic or the steps. Stop only at the CONFIRMATION GATE. If I name a topic, use it. If not, pick one.

## WORKFLOW

0. PREFLIGHT
   - `git pull`. Check `ffmpeg -version`. Call the OpenQueue `status` tool and note the connected networks, test mode, and the PC's time and time zone.
   - If OpenQueue is not running, carry on and say at the gate that posting needs it started.

1. TOPIC
   - Search the web for recent news in the topic area (last 7 days). Pick one well-documented story that is not already in the repo. Tell me the topic in one line.

2. RESEARCH AND ARTICLE
   - Collect sources, keep a claim ledger (claim, evidence, source, confidence), write the article as one HTML file, then attack it and rewrite it.
   - Images go in an `images/` folder next to the article, with relative paths and alt text. Before the gate, open the page in a headless browser and confirm every image loaded.

3. VIDEO
   - One vertical MP4: 1080x1920, H.264 video, AAC audio, under 60 seconds, with narration and music.
   - Music must be original or royalty-free with a license that allows social media. Use a synthetic voice, never a copy of a real person's voice.
   - Check it with `ffprobe` (size, length, audio track).

4. DESCRIPTION
   - Save `description.txt` with a caption that includes the marker [PASTE ARTICLE LINK HERE].
   - Also write a YouTube title (100 characters or fewer) and 3 to 6 tags.
   - Limits: TikTok and Instagram captions 2,200 characters, YouTube description 5,000, Threads 500.

5. CONFIRMATION GATE
   - Show me the article, the video, the description, the claim ledger, and the POSTING PLAN: networks, exact time in my time zone, caption per network, YouTube title/tags/privacy, whether OpenQueue is in test mode, and anything the platforms may want disclosed (AI voice, AI images).
   - Wait for my yes. My yes covers the push and the scheduling as shown. Replacing the link marker with the real link is the only change allowed afterwards.

6. PUSH
   - Commit as me (see GIT IDENTITY). Push the article first, work out its live address, fetch it, and confirm it really returns the article. If it never comes up, stop and tell me.
   - Put the verified link into `description.txt` (no marker may remain). Then commit and push the video, then the description and claim ledger.

7. POST WITH OPENQUEUE
   - `status` again. Then `upload_media` with the absolute path of the MP4.
   - `create_post` with the networks, the caption (real link inside), `text_overrides` only where a network needs one, the `media_id`, and `scheduled_at` as ISO 8601 with my UTC offset (for example 2026-12-26T18:00:00-06:00).
   - `youtube`: title, tags, privacy, and `contains_ai_content: true` if the voice or visuals are AI-made.
   - `tiktok`: `privacy: "SELF_ONLY"` until TikTok approves my app, and `contains_ai_content: true` if the voice or visuals are AI-made.
   - Then `list_posts` with status `scheduled` and tell me the post id, networks, time, and any warnings.
   - If it is refused, fix what the error names and try once more. If it still fails, save the caption in `drafts/<slug>/post-ready.txt`, tell me what OpenQueue said, and stop.
   - When I ask how it went, call `list_posts` and report each network's result as it is.

## GIT IDENTITY

Run these inside the repo before the first commit:

    git config user.name "YOUR NAME"
    git config user.email "YOUR EMAIL"

Commit and push to main. Keep a "Co-Authored-By: Claude" line at the end of each commit message. After pushing, confirm the commits show my account as the author.

## YOUR OWN WRITING RULES

Add your own here: your voice, your sourcing standards, what to avoid. The sections above only cover the plumbing.
