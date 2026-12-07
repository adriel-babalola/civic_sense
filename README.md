# CivicSense

> **Truth awareness, so every decision is an informed one.**

CivicSense is a truth-awareness and civic-sensitisation platform for Nigeria. The
goal is a habit, not a single answer: that people pause before they forward, and
reach decisions they can stand behind. Checking individual claims is how that gets
done, not the whole point of it.

It runs where the claims are: a WhatsApp and Telegram bot, a public website, and a
moderation console. A claim sent as text or as a screenshot comes back labelled
**VERIFIED**, **FALSE**, **MISLEADING** or **UNVERIFIED**, with the sources it was
read from, so the reader can judge the evidence instead of taking our word for it.

This is a monorepo. The website and the server are separate deployments that share
one API.

---

## What's in it

- **Claim checking** on WhatsApp, Telegram and the web. Text or image in, a sourced
  verdict out.
- **Live verification feed** (`/live`). Every response carrying the CivicSense
  **civic tag**, newest first, so off-topic chatter never appears.
- **Incident map** (`/map`). Scraped news tagged to the Nigerian state it names,
  plus anonymous reports a moderator has approved, grouped by state. Every state is
  clickable.
- **Anonymous reporting** (`/report`). No name, email or account. Optional photo
  evidence (metadata-stripped in the browser) and/or a video link. Reports land in
  the moderation queue tagged **unverified**; approved ones appear on the map.
- **2027 election calendar** (`/calendar`). Statutory milestones with Google
  Calendar, Apple Calendar and `.ics` sync, plus an email-the-calendar flow.
- **Politician directory and profiles** (`/politicians`). 36 profiles covering the
  18 presidential tickets INEC certified for 16 January 2027, generated from that
  single primary document.
- **Share previews.** Each profile returns Open Graph tags so a link shared on
  WhatsApp shows that person's name and photo.
- **Moderation console** (`/_admin`). JWT-authenticated. Reports, fact-check claims,
  profile-adjustment suggestions and feedback inboxes.
- **Feedback** (`/feedback`) surfaced in the console's sidebar.

---

## Repository layout

| Path | What it is | Stack | Deploy |
|---|---|---|---|
| `website/` | Public site, admin console, and a Vercel function for share previews | React 19, Vite, Tailwind 4, React Router, Leaflet | Vercel (or any static host) |
| `server/` | Bot, API, fact-check pipeline, RSS scraper, moderation queue | Node, Express, Mongoose, DeepSeek/OpenRouter, Tavily, Resend | Render (see `render.yaml`) |
| `docs/` | Architecture notes, API reference, planning context, research | Markdown + research assets | — |
| `civic_sense_v1/` | Earlier Next.js and dashboard prototypes. Superseded, not built | Next.js / React | Not deployed |

---

## Quick start

Two terminals, because the website returns nothing useful without the API.

```bash
# 1. API on :3000
cd server
npm install
cp .env.example .env          # fill in the keys marked required
npm start

# 2. Website on :5173
cd website
npm install
npm run dev
```

Vite proxies `/api` to `http://localhost:3000`, so no website environment file is
needed for local development. Open <http://localhost:5173>.

### Checks and tests

```bash
# website
cd website
npm run lint        # ESLint
npm test            # Vitest: route smoke tests + feature tests
npm run build       # production bundle into dist/
npm run check       # lint + test + build

# server
cd server
npm run test:features   # state tagging + CIVIC tag unit tests
npm run test:e2e        # boots an in-memory MongoDB and drives the real API
npm start               # run the API
npm run backfill:civic  # one-off: classify old records that predate the CIVIC tag
```

`test:e2e` needs `mongodb-memory-server` (installed on demand). The website test
suite mounts every route against a stubbed API and asserts each page renders,
submits and gates correctly.

---

## Configuration

### Website

Every website setting resolves in one file, `website/src/config/config.js`. Copy
`website/.env.example` to `website/.env` / `.env.local` and set what you need.

| Variable | Default | Purpose |
|---|---|---|
| `VITE_API_URL` | `https://civic-sense-8d2m.onrender.com` | API origin. Set to `http://localhost:3000` for a local API. |
| `VITE_SITE_URL` | `https://civicsense.fyi` | Canonical and share URLs. |
| `VITE_WHATSAPP_NUMBER` | — | Bot number for the WhatsApp links. |
| `VITE_CONTACT_EMAIL` / `VITE_PRIVACY_EMAIL` | `civicsense.ng@gmail.com` | Contact addresses. |
| `VITE_FEATURE_FACTCHECK` | `true` | Set `false` to remove `/fact-check`. |
| `VITE_FEATURE_POLITICIANS` | `true` | Set `false` to remove `/politicians`. |
| `VITE_FEATURE_MAP` | `true` | Set `false` to remove `/map`. |
| `VITE_FEATURE_FEED` | `true` | Set `false` to remove `/live`. |
| `VITE_FEATURE_REPORTS` | `true` | Set `false` to remove `/report`. |
| `VITE_FEATURE_CALENDAR` | `true` | Set `false` to remove `/calendar`. |
| `VITE_REPORT_LIMIT_MAX` / `VITE_REPORT_LIMIT_WINDOW_MS` | `8` / `3600000` | Per-browser report throttle. |

A feature set to `false` removes the surface properly: the card, the nav link and
the route. `FeatureGate` renders the 404 page, so a disabled feature is unreachable
by URL, not merely unlisted.

### Server

`server/.env.example` lists every key. The ones without a working default:

| Variable | Purpose |
|---|---|
| `MONGODB_URI` | Article index, fact-checks, reports, feedback, subscribers |
| `DEEPSEEK_API_KEY` / `OPENROUTER_API_KEY` | The model behind the verdict and the intent router |
| `TAVILY_API_KEY` | Live search during a fact-check |
| `JWT_SECRET` | Signs admin-console sessions |
| `META_WHATSAPP_*` | WhatsApp Cloud API channel |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_WEBHOOK_SECRET` | Telegram channel |
| `RESEND_API_KEY` | Election-calendar email delivery |
| `SCRAPE_SECRET` | Protects the manual `/api/scrape` trigger |
| `ARTICLE_TTL_DAYS` | How long scraped articles are kept (default 180) |

The pipeline degrades honestly without keys: with no model key `/api/factcheck`
returns an error rather than inventing a verdict, and with no database the
moderation queue reads as empty rather than pretending to hold reports.

---

## Deployment

### Website (Vercel)

Static output in `dist/`. `website/vercel.json` adds the SPA fallback so a deep
link like `/politicians/peter-gregory-obi` reaches the app, gives hashed assets a
one-year cache, and sets security headers.

Share previews need per-url HTML, which a static SPA cannot produce. So
`website/api/og.js` is a Vercel serverless function, and `vercel.json` rewrites
`/politicians/:slug` to it **only for crawler user-agents** (WhatsApp, Facebook,
X, Telegram, search engines). Human visitors get the SPA as normal. Run
`node scripts/gen-og-data.mjs` to regenerate `api/politician-og.json` and the
public profile images after changing the roster.

If the API is on a different domain, set `VITE_API_URL` to its origin.

### Server (Render)

`render.yaml` describes the service: `npm install`, `node server.js`, health check
`/api/live`. It needs a reachable `MONGODB_URI`; without one the moderation
endpoints return empty lists rather than failing loudly.

---

## The bot

Send a claim to the WhatsApp or Telegram bot. The pipeline:

1. Classify the message (fact-check, civic info, chat, or off-topic) and tag it with
   the **civic flag**.
2. Extract the claim, from text or from an image.
3. Search the local RSS index and live search in parallel, then keep only articles
   whose content actually addresses the claim.
4. Read the evidence once and return a structured verdict.
5. Format it for the channel, with source links.

### The CIVIC tag

Every LLM response is tagged **civic** or not, by subject: Nigerian public life is
civic; a general-knowledge question (say, a space mission) is not. Only responses
carrying the civic tag appear on `/live`, so the public feed stays on-mission.
Modules: `server/services/llmRouter.js`, `server/services/messageRouter.js`.

---

## Anonymous reporting flow

1. A visitor fills `/report`: incident type, a description, the state and LGA, and
   optional evidence (a photo and/or a link). No identity field exists.
2. The photo is re-encoded in the browser (metadata stripped, long edge capped)
   before upload. The report is `POST`ed to `/api/reports`.
3. It lands in `/_admin/reports` tagged **pending / unverified**.
4. A moderator approves or rejects it. An **approved** report appears on `/map`
   under its state, alongside verified news.

---

## Incident map

`/api/incidents/map` returns every Nigerian state with (a) recent reporting tagged
to it by `server/services/geo.js`, and (b) approved anonymous reports for it. The
map draws state outlines compiled into the bundle (`website/scripts/build-boundaries.mjs`)
over a graticule and plots state-capital centroids.

**No tile server is used, by choice.** A tile request would disclose each visitor's
IP address and the exact area they loaded to a third party. Boundaries are
geoBoundaries gbOpen ADM1, CC BY 4.0, credited on the map.

---

## Data sources

| Data | Source | Licence / citation |
|---|---|---|
| Candidates, parties, running mates, ages, genders | INEC final list of candidates, published 12 September 2026 | Primary source, transcribed into `website/src/data/elections2027.js` |
| State boundaries | geoBoundaries gbOpen NGA ADM1, compiled into the bundle | CC BY 4.0, credited on the map and `/credits` |
| Politician portraits | Wikimedia Commons, plus US federal and Voice of America public-domain material, and a researched pack | Per image, recorded in `website/src/data/photos.js` and `photoPack.js`, listed on `/credits` |

`/credits` renders the full attributions in one place, because a CC BY or CC BY-SA
licence requires credit and "somewhere in the repo" is not where a reader looks.

---

## What this system does not do

Stated here because the code is the honest source and the claims should match it.

- **The public record sections are mostly empty, on purpose.** Career, education,
  statements, investigations and record arrays ship empty and render as an explicit
  "nothing verified yet". Naming a living person as corrupt is defamatory if it is
  wrong, so every sourced entry needs a primary-source URL and a named review before
  it ships.
- **"Verified" on a profile means one narrow thing**: INEC cleared that person to
  contest. It is scoped to the candidacy alone.
- **Being a candidate is not a record.** A ticket says who is running and with whom,
  and nothing about anyone's conduct.
- **Most profiles have no photograph.** A portrait is used only when its licence is
  clear. Stock images and news-scraped photos are never used. The rest render
  initials.
- **Evidence images are stored as capped data URLs** in the report document, not in
  a file store. Large images are downscaled in the browser first.
- **The local government roster is incomplete.** Where no official roster is
  transcribed, the report form falls back to a free-text LGA field, which is worse
  for data quality but better than sending a report to the wrong LGA.
- **No analytics vendor and no tracking script of any kind.** Numbers on the
  console describe the fact-check records, not visitors.

---

## Design

The visual language derives from `civic_sense_v1/fc_dashboard`: `#0a0a0a` surface,
`#141414` cards, `#1e1e1e` borders, Inter, green accents, restrained motion, visible
focus rings. Tokens live in `website/src/styles/index.css`. Leaflet is bundled
rather than loaded from a CDN, because a CDN request is a third party learning who
visited.

---

## Licence

See `website/LICENSE`.
