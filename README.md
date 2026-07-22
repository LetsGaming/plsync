# plsync — Spotify → YouTube Music playlist sync

Node.js CLI that mirrors a Spotify playlist into a YouTube Music playlist, on demand, with no
Premium subscription on either side. Two-way sync is implemented and tested but currently
unreachable for free accounts — see below.

## The Spotify situation (February 2026)

Spotify put Development Mode behind Premium. The requirement is on the **app owner's** account and
it gates the whole mode, not a category of endpoints — a blocked app cannot read either. Extended
Quota Mode is exempt but needs a registered business with 250,000 monthly active users.

So this tool reads Spotify **without a developer app at all**, via the public embed page that
`open.spotify.com/embed/playlist/{id}` serves to any browser. No login, no app, nothing for the
Premium gate to block.

| | `spotify.source: "public"` (default) | `spotify.source: "api"` |
| --- | --- | --- |
| Premium needed | no | yes, on the app owner |
| Playlists | public only | private and public |
| Direction | `to-youtube` only | `both` |
| Stability | unofficial, can break | supported |

The YouTube side is unaffected by any of this: YouTube and YouTube Music share a playlist store, so
writing through the YouTube Data API shows up in the YTM app, and Premium changes nothing there.

**What the public reader gives up:** private playlists, and writing back to Spotify. There is no
non-API mechanism for adding a track to a Spotify playlist, so the YouTube → Spotify direction has
no free path at all. Set `spotify.source` to `"api"` if you later get Premium and the two-way engine
comes back without further changes.

**What it does not give up:** duration. The embed data carries millisecond durations, so the matcher
keeps the signal that separates a radio edit from the album version.

## The YouTube quota, and what this does about it

The YouTube Data API is free but rationed, in three independent daily buckets resetting at midnight
Pacific:

| Bucket | Budget | What it pays for |
| --- | --- | --- |
| General units | 10,000/day | `playlistItems.insert`/`.delete` at 50 each -> **~200 writes/day** |
| `search.list` calls | 100/day | one per unmatched track -> **100 lookups/day** |
| `videos.insert` calls | 100/day | unused here |

A 500-track first sync would take five days on official search alone. Two things fix that:

1. **A persistent resolution cache** (`data/links.json`). Each track is looked up once, ever.
   Steady-state runs where nothing changed cost about 4 units.
2. **A resolver chain.** Search runs against YouTube Music's own web endpoint via the unofficial,
   read-only [`ytmusic-api`](https://www.npmjs.com/package/ytmusic-api) package — no quota, and real
   song results with artist, album and duration rather than generic video hits. Official
   `search.list` sits behind it as a fallback. **Writes always go through the official API.**

Set `"resolvers": ["ytdata"]` to stay entirely official at 100 new tracks/day.

## Setup

```bash
npm install
cp config.example.json config.json
cp .env.example .env
```

Only Google credentials are needed in the default configuration. Console -> new project -> enable
**YouTube Data API v3** -> Credentials -> OAuth client ID -> **Desktop app**, with
`http://127.0.0.1:8889/callback` as an authorised redirect URI.

> Leave the consent screen in *Testing* and the refresh token expires after 7 days. Publishing the
> app fixes that; you click through an "unverified app" warning once.

```bash
node src/cli.js login youtube
node src/cli.js sync --dry-run
```

Put your playlist IDs in `config.json` (URLs are fine, they get parsed). The Spotify playlist must
be public — you can toggle that in the Spotify client without changing anything else about it.

## Usage

```bash
node src/cli.js sync --dry-run        # show the plan, write nothing
node src/cli.js sync                  # do it
node src/cli.js sync --pair main      # one pair only
node src/cli.js status                # snapshot + cache stats
node src/cli.js quota                 # today's remaining YouTube budget
node src/cli.js debug-embed <id>      # what the public Spotify reader sees
```

Exit codes: `0` clean, `1` failed, `2` bad usage, `3` partial (stopped on quota — run again after
the reset).

`debug-embed` is the first thing to run when Spotify reshapes their page: it prints how many JSON
islands the page carried, how many tracks were parsed, whether a token was present, and the first
few tracks. That turns a breakage into a five-minute fix instead of a guessing game.

## How the sync decides what to do

A sync cannot work from the two live playlists alone: a track on Spotify but not on YouTube could
mean *added here* or *deleted there*, and those need opposite actions. Each run diffs three things —
Spotify now, YouTube now, and the snapshot from the last successful run (`data/sync-state.json`).

- In the snapshot on one side only -> **deleted** -> propagate the removal.
- Not in the snapshot at all -> **added** -> resolve it and copy it over.
- First run has no snapshot, so nothing is treated as a deletion. Tracks already on both sides are
  linked without writing.

Guardrails:

- **Delete ceiling.** A run may delete at most 25% of what it knew about (minimum 5). `--force`
  overrides.
- **No partial reads.** If the embed page returns fewer tracks than it declares and pagination
  fails, the run aborts rather than syncing a truncated playlist — a short read is indistinguishable
  from a mass deletion.
- **Writes gate links.** A track counts as synced only after its write succeeded, so failures retry
  next run instead of being silently lost.

Matching is scored: normalised title (0.5), artist (0.35), duration within 8s (0.15), 0.62 floor.
Decoration like `(Official Video)` and `- 2011 Remaster` is stripped; things that change *which
recording is meant* — `(Kavinsky Remix)`, `(Live in Paris)` — are kept. No confident match means the
track is logged, cached as unresolvable for two weeks, and left alone rather than guessed at.

## Scheduling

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

`systemctl --user enable --now plsync.timer`, plus `loginctl enable-linger $USER` to run without an
active session.

## Layout

```
src/core/         pure domain: normalisation, scoring, the three-way merge planner
src/adapters/     one per upstream, all behind PlaylistPort / ResolverPort
src/infra/        shared HTTP client, quota ledger, atomic JSON store, logger
src/services/     sync orchestration
src/cli.js        composition root — the only file that wires things together
```

Both Spotify readers implement the same `PlaylistPort`, which is why swapping between them is a
config key rather than a code change. Everything upstream-facing returns a `Result` rather than
throwing; a slow or angry API is expected, not exceptional.

`test/playlistPortContract.js` is one suite run against every `PlaylistPort`; the mock runs it on
every `npm test`. Point `createPort` at a real adapter and a throwaway playlist to run it live.

```bash
npm test
```

## Known limits

- **The public reader is unofficial and will break eventually.** The parser finds the track list by
  shape rather than by path, so it survives reshuffles, but not a format change. `debug-embed` is
  the diagnostic.
- **Public playlists only** in the default mode. Private ones need an API app, which needs Premium.
- Spotify local files and podcast episodes are skipped; they have no counterpart.
- `playlistItems.delete` costs 50 units, so a large one-off cleanup can hit the daily cap. It resumes.
- YouTube "Liked Music" (`LM`) and auto-generated mixes are not writable through the API.
- Rare or region-locked tracks may resolve to a video that cannot be inserted; that is reported per
  track and the bad mapping is dropped rather than cached.
