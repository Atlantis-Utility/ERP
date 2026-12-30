# Handoff: Atlantis ERP, vault fixes and AI marketing

State as of 2026-12-29. Written for a Claude Code session on another computer.
Read `AGENTS.md` first: it holds the project rules. This file holds what was
done, what isn't finished, and what the code alone won't tell you.

## Where things stand

| Work | State |
|---|---|
| Vault passkey by emailed code, no Outlook needed | Live (`d6cdc19`) |
| Vault sharing fix for non-admins | Live (`40efd0e`), SQL already run on the live database |
| AI Marketing page | Built and tested with stand-ins. **Not live, not on `main`** |
| Marketing videos | First 3D film made; owner's verdict on it pending |

**The Marketing code is not in this commit.** Look for a `feat/marketing`
branch on GitHub. If there isn't one, the code exists only as uncommitted work
on the original laptop, in `Desktop/ERP`. Get it pushed from there. Don't
rebuild it.

## Setting up a new computer

1. Clone the repo, run `npm ci`, then `npm run dev`.
2. Create `.env.local`. It is gitignored, so it never comes with the code. The
   login page returns a 500 without `NEXT_PUBLIC_SUPABASE_URL` and
   `NEXT_PUBLIC_SUPABASE_ANON_KEY`; server features also need
   `SUPABASE_SERVICE_ROLE_KEY`.
3. Take the values from the Vercel project behind `erp.atlantisutility.com`,
   or from a teammate.

**Check which database the keys belong to.** The owner has another ERP with a
different database, and the `.env.local` on the original laptop was pulled from
that one by mistake. Don't copy that file. Compare the Supabase address with
the live site's before changing any data.

With the correct keys, localhost works on live customer data. Opening the
Tickets page may also send customers a real "we got your message" email.

## Deploying

A push to `main` deploys to https://erp.atlantisutility.com in about 90
seconds. Database migrations are not automatic: someone runs each file from
`supabase/` in the live Supabase SQL Editor.

`main` was force-pushed at some point before 2026-12-29. If an old clone
disagrees with GitHub, back it up and reset to `origin/main`; don't merge.

## Vault

- **Passkey setup and reset:** a one-time code goes to the person's own login
  email, whichever provider they use. See
  `app/api/vault/passkey/verify-email/route.ts` and
  `components/vault/VaultUnlockGate.tsx`. It needs `RESEND_API_KEY` and
  `RESEND_FROM_EMAIL`; the owner says email is configured on the live site.
- **Sharing:** `vault_has_share()` called itself through row-level security and
  overflowed the stack for any non-admin with a shared item. It is now
  `security definer`. See `supabase/migration-fix-vault-share-recursion.sql`.
- **Unconfirmed:** that the person who reported the sharing bug now sees the
  credential, and that a Zoho user received a code.

## Marketing page

Route `/marketing`, administrators only.

- **Posts:** AI drafts a week ahead: single graphics, carousels and videos of
  about 25 seconds, with a caption for each platform. An administrator
  approves each one, then Buffer publishes it at 9am Pacific.
- **Lead emails:** up to five drafts a day plus two follow-ups. A person sends
  them from their own mailbox. Replies are marked by hand.
- **This week:** posts published, leads, emails sent, replies, appointments.

**Rules to keep:** nothing is posted or emailed without a person approving it.
Customer stories use only real reviews. No invented prices or claims.

| File | What it does |
|---|---|
| `lib/marketing/facts.ts` | Everything the AI may claim, pain points, pages and keywords |
| `lib/marketing/posts.ts` | Drafting, approving, publishing, the daily run |
| `lib/marketing/starter.ts` | The hand-written first week |
| `lib/marketing/voice.ts` | Google Chirp 3 HD narration, saved and reused |
| `lib/marketing/media.ts`, `card.tsx` | Videos, carousels and graphics |
| `lib/marketing/buffer.ts` | Buffer API |
| `lib/marketing/outreach.ts` | Lead emails and the weekly report |
| `app/api/cron/marketing/route.ts` | Daily job, `0 15 * * *` UTC |

**Decisions made**
- Platforms: LinkedIn, Facebook, Instagram, TikTok, Google Business Profile
  and Pinterest, all through Buffer.
- Voice: Google. ElevenLabs was built first, then replaced at the owner's
  choice to stay free.
- Look: the app's theme and the official logo.
- Cold email should not go out from `atlantisutility.com` in bulk; it could
  hurt delivery of support, billing and vault emails.

**Tested:** 54 of 54 end-to-end checks, types, lint and the production build.
Those checks used stand-ins for Google, Buffer, the AI and Supabase. The test
scripts were temporary and are not in the repo.

**Not tested:** a real Google voice, a real Buffer post, the AI's own writing,
and making a video on Vercel.

### To make it live

1. Get the owner's clear yes to push the Marketing code to `main`. They have
   not given it.
2. In the live Supabase SQL Editor, run `supabase/migration-marketing.sql`,
   then `supabase/migration-marketing-formats.sql`. The owner said "done" after
   the first was requested, so check whether it ran. The second is safe to
   repeat.
3. In the live Vercel project, set `BUFFER_API_KEY` (the owner says an API key
   was added; check it's this one), `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION`,
   `ANTHROPIC_API_KEY` and `CRON_SECRET`. The speech key comes from an Azure
   AI Speech resource; the free F0 tier covers half a million characters a
   month and a week of videos uses about one per cent of that. The region is
   the resource's own, like `westus`. Without them, videos are silent and the
   rest works.
4. Connect the social profiles in Buffer. The free plan covers three, so start
   with LinkedIn, Facebook and Google Business Profile.
5. Tick **Marketing** on the Employees page for whoever needs it.
6. Open Marketing, choose a voice, add the first week, and approve one post to
   check that it publishes.

## Videos

The first three videos were flat animation, and the owner rejected them as
not good enough. They asked for the style of their own earlier 3D films, so the
7 p.m. story was remade as a 37-second 3D cartoon: "Who answers at 7pm".

**Next:** get the owner's verdict. If it's a yes, remake the missed-call and
keep-your-number videos the same way.

**What makes the style work**
- 3D characters whose faces act. The desk phone is a character too.
- Camera cuts timed to individual words, about 15 shots in 37 seconds.
- An acted AI voice (Chatterbox Turbo), chosen from several takes. Record in
  parts under about 20 seconds: every 30-second take turned to gibberish near
  the end. Transcribe each take to check it.
- Large captions with the spoken word in orange.
- Loudness about -14.5 LUFS, 1080x1920, 30 fps.
- Put cuts halfway between frames and make focus changes instant. Otherwise
  the motion blur leaves a double image or a dark frame at the cut.

**These files are only on the original laptop**
- Finished videos and posts: `Downloads/Atlantis Marketing`, also on the Desktop.
- Film source: `Desktop/Atlantis Marketing/3D film source`. Its scripts
  contain paths to that laptop, which need changing elsewhere.
- Tools it depends on: the owner's reels folder (voice and word timing) and the
  `director` skill in `~/.claude/skills`. The voice step used an NVIDIA GPU.

The Marketing page cannot make films like this. It makes simpler ones.

Before posting: turn on the AI label on Instagram and TikTok, and confirm the
AI receptionist is set up to collect a name, problem and address, because the
film says it does.

## This repo is public

Anyone can read it, including this file. Never put keys, customer details or
unfixed security problems in a commit. Ask the owner for the open security
notes; they were given in chat, not here.

Ask before pushing to `main`, because it deploys to the live site.
