# plsync — two-way Spotify ⇄ YouTube Music playlist sync

Node.js CLI that keeps a Spotify playlist and a YouTube Music playlist in step, in both
directions. Additions propagate both ways; deletions propagate too, once the tool has a snapshot
to compare against.

## Why this works without Premium on either side

- **Spotify** gates *playback* behind Premium (Web Playback SDK, transfer playback, `user-modify-playback-state`).
  Reading and writing playlists is not gated. The scopes requested here are playlist-only.
- **YouTube Music** has no official API, but YouTube and YouTube Music share the same playlist
  store. A playlist written through the YouTube Data API shows up in the YouTube Music app.
  Premium changes nothing about API access.

No cookies are scraped for writes, and no password ever touches this tool — both sides use normal
OAuth.

## The quota problem, and what this does about it

The YouTube Data API is free but rationed, in three independent daily buckets that reset at
midnight Pacific:

| Bucket | Budget | What it pays for |
| --- | --- | --- |
| General units | 10,000/day | `playlistItems.insert` and `.delete` cost 50 each → **~200 writes/day** |
| `search.list` calls | 100/day | one search per unmatched track → **100 lookups/day** |
| `videos.insert` calls | 100/day | not used here |

A 500-track first sync would take five days on official search alone. Two things fix that:

1. **A persistent resolution cache** (`data/links.json`). A track is looked up once, ever. Steady-state
   runs where nothing new was added cost about 4 units total.
2. **A resolver chain.** Searching runs against YouTube Music's own web endpoint via the
   unofficial, read-only, unauthenticated [`ytmusic-api`](https://www.npmjs.com/package/ytmusic-api)
   package, which costs no quota and returns real song results (artist, album, duration) instead of
   generic video hits. The official `search.list` sits behind it as a fallback. **All writes go
   through the official API** — the unofficial path is never used to modify anything.

Set `"resolvers": ["ytdata"]` if you would rather stay entirely on official endpoints and accept
100 new tracks per day.

## Setup

```bash
npm install
cp config.example.json config.json
cp .env.example .env
```

**Spotify** — [developer dashboard](https://developer.spotify.com/dashboard) → Create app → Web API.
Redirect URI must be `http://127.0.0.1:8888/callback`. `localhost` has been rejected since April 2025;
it has to be the IPv4 literal. Copy the client ID into `.env`. No client secret needed — the flow is
Authorization Code + PKCE.

**Google** — [console](https://console.cloud.google.com) → new project → enable **YouTube Data API v3**
→ Credentials → OAuth client ID → **Desktop app**. Add `http://127.0.0.1:8889/callback` as an
authorised redirect URI. Copy client ID and secret into `.env`.

> Leave the OAuth consent screen in *Testing* and your refresh token dies after 7 days, forcing a
> weekly re-login. Publishing the app fixes that; you will click through an "unverified app" warning
> once, which is expected for a personal tool.

Then authorise once per platform and fill in your playlist IDs (URLs work, they get parsed):

```bash
node src/cli.js login spotify
node src/cli.js login youtube
```

## Usage

```bash
node src/cli.js sync --dry-run     # show the plan, write nothing
node src/cli.js sync               # do it
node src/cli.js sync --pair main   # one pair only
node src/cli.js status             # snapshot + cache stats
node src/cli.js quota              # today's remaining YouTube budget
```

Exit codes: `0` clean, `1` failed, `2` bad usage, `3` partial (stopped on quota — just run again
after the reset).

## How the sync decides what to do

A two-way sync cannot work from the two live playlists alone: if a track is on Spotify but not on
YouTube, that could mean *added here* or *deleted there*, and those need opposite actions. So each
run diffs three things — Spotify now, YouTube now, and the snapshot from the last successful run
(`data/sync-state.json`).

- In the snapshot on one side only → **deleted** on the other → propagate the removal.
- Not in the snapshot at all → **added** → resolve it and copy it over.
- First run has no snapshot, so nothing is ever treated as a deletion. Tracks already present on
  both sides are simply linked, without writing.

Two guardrails on top:

- **Delete ceiling.** A run may delete at most 25% of the tracks it knew about (minimum 5). A
  truncated read cannot wipe the other playlist. `--force` overrides.
- **Writes gate links.** A track is only recorded as synced after the write for it succeeded, so
  anything that failed is retried next run rather than silently lost.

Matching is scored, not exact: normalised title (0.5), artist (0.35), duration within 8s (0.15),
with a 0.62 floor. Decoration like `(Official Video)`, `- 2011 Remaster` and `feat. …` is stripped;
things that change *which recording is meant*, like `(Kavinsky Remix)` or `(Live in Paris)`, are
kept. A track with no confident match is logged, cached as unresolvable for two weeks, and left
alone — never guessed at.

## Scheduling

systemd user timer, hourly:

```ini
# ~/.config/systemd/user/plsync.service
[Service]
Type=oneshot
WorkingDirectory=%h/spotify-ytmusic-sync
ExecStart=/usr/bin/node src/cli.js sync

# ~/.config/systemd/user/plsync.timer
[Timer]
OnCalendar=hourly
Persistent=true
[Install]
WantedBy=timers.target
```

`systemctl --user enable --now plsync.timer`, and `loginctl enable-linger $USER` if it should run
without an active session.

## Layout

```
src/core/         pure domain: normalisation, scoring, the three-way merge planner
src/adapters/     one per upstream, all behind PlaylistPort / ResolverPort
src/infra/        shared HTTP client, quota ledger, atomic JSON store, logger
src/services/     sync orchestration
src/cli.js        composition root — the only file that wires things together
```

Everything upstream-facing returns a `Result` rather than throwing; a slow or angry API is an
expected condition, not an exception.

### Contract testing

`test/playlistPortContract.js` is one suite run against every `PlaylistPort`. The mock runs it on
every `npm test`. To run it against a real backend, point `createPort` at the real adapter and a
throwaway playlist — that is what keeps the mock honest.

```bash
npm test
```

## Known limits

- Spotify local files and podcast episodes are skipped; they have no counterpart.
- `playlistItems.delete` costs 50 units, so a huge one-off cleanup can hit the daily cap. It resumes.
- YouTube "Liked Music" (`LM`) and auto-generated mixes are not writable through the API. Use a
  normal playlist.
- The unofficial search path can break without notice; the chain falls back to official search, and
  you can pin `"resolvers": ["ytdata"]` to opt out entirely.
- Rare or region-locked tracks may resolve to a video that cannot be inserted. That failure is
  reported per track and the bad mapping is dropped, not cached.
