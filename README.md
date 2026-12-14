# Sympathy

Anonymous apologies, and kind words from strangers.

This build adds the **anonymous public comment system** (feature 16): anyone can
leave comments and replies under a published apology without an account, react
with ❤️ 🫂 🥺 🕊️ 🫶, and report comments. Every comment is screened before it
appears, and moderators review, hide, remove and block from `/admin`.

## Host it on Cloudflare (Workers + D1)

The site runs on Cloudflare Workers, with pages served as static assets and
comments stored in a D1 (SQLite) database. The database is created on the first
deploy and its tables on the first request, so there are no migrations to run.

**From the dashboard:** Workers & Pages → Create → Import a repository → pick
this repo. Keep the build settings (deploy command `npx wrangler deploy`). After
the first deploy, open the Worker → Settings → Variables and Secrets and add:

- `SERVER_SECRET` (secret): a long random string
- `ADMIN_TOKEN` (secret): the password for `/admin`

Every push to `main` then redeploys automatically.

**From your computer:** `npm install`, `npx wrangler login`, `npx wrangler deploy`,
then `npx wrangler secret put SERVER_SECRET` and `npx wrangler secret put ADMIN_TOKEN`.

## Run it locally

Needs Node.js 22.5 or newer.

```bash
cp .env.example .env      # Windows: copy .env.example .env
# edit .env: set SERVER_SECRET (long random string) and ADMIN_TOKEN
npm start                 # plain Node: http://localhost:3000, admin at /admin
npm test
```

Or run the real Workers runtime: put the same two values in `.dev.vars` and run
`npm install` then `npm run dev`.

## How it works

| Area | Details |
| --- | --- |
| Posting | No sign-up. A comment box with placeholder "Leave a few kind words for this stranger…", a character counter (1000 max), a Post Comment button, an anonymity confirmation, a success notice, and loading and error states. |
| Names | Each visitor gets a gentle name per apology ("A Stranger", "Another Soul", "Someone Who Understands", and 17 more). It stays the same within one apology, so conversations read clearly, but differs between apologies, so nobody can be followed around. |
| Replies | Up to 3 levels (comment, reply, reply to reply). Replying at the deepest level continues the same conversation at that level. |
| Sorting | Oldest first (default, chronological) or newest first. Replies always read oldest first. |
| Reactions | One per visitor per comment; tap another to change it, tap yours again to remove it. Counts are real only. |
| Reports | Reasons include unkind, hate, harassment, threat, spam, personal info, sexual, someone at risk. Three separate reports hide a comment until a moderator looks (two for threats or sexual content). |
| Screening | Rules check hate speech, harassment, threats, spam and duplicates, personal info (names, addresses, handles, ID and card numbers), phone numbers and emails, links and malicious links, sexual and exploitative content, and self-harm mentions. Anything flagged waits for review and is shown only to its writer as "waiting for a gentle review". Optional AI screening with a model you train with Unsloth: see `moderation/README.md`. |
| Abuse prevention | Severe flags add strike points. 6 points in 24 hours pauses posting from that browser and network for a day. Moderators can block a sender for 7 days. Rate limits on comments, reactions, reports and admin sign-in. |
| Admin (`/admin`) | Queues for waiting, reported, hidden, published and removed comments; approve, hide, remove, dismiss reports, block sender; turn comments on or off per apology; publish or hide apologies; lift blocks. |
| Privacy | No accounts, profiles, usernames or direct messages. A random cookie token is stored only as a keyed hash. IP addresses are never stored; only a keyed hash mixed with the date (stops matching after a day). No internal ids or hashes are sent to browsers. The privacy page says plainly that no website can promise perfect anonymity. |

## Notes

- The same code runs on Cloudflare (`src/worker.js`) and on Node (`server.js`); `src/app.js` holds all the logic.
- On Cloudflare the visitor's IP comes from `CF-Connecting-IP` and is only ever hashed. Workers logs are off.
- When self-hosting with Node behind HTTPS, set `NODE_ENV=production` (Secure cookies) and `TRUST_PROXY=1` behind a reverse proxy.
- AI screening: on Cloudflare, set `MODERATION_AI_URL` to your Unsloth server's public HTTPS address (Unsloth can expose one through a Cloudflare tunnel). See `moderation/README.md`.
