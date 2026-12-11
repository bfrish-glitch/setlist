# Setlist

One music player for every service you pay for (and the free ones), with playlists that mix sources song by song. Built for friends and family, not the public.

**Live app:** https://bfrish-glitch.github.io/setlist/ (on your phone, open it and use *Add to Home Screen*)

## How it works

Setlist never touches the audio from paid services. Each service plays through its own official player, and Setlist is the conductor: a playlist is just a list of `{ source, sourceId, title, … }` entries, and when one track ends the player hands off to whichever service owns the next one.

```
src/
  config.ts              Public config (Spotify client ID, server URL)
  types.ts               Track + Playlist shapes shared by everything
  sources/
    types.ts             SourceAdapter interface every service implements
    relisten.ts          Relisten API client + <audio> playback
    nugs.ts              nugs.net via the relay; tokens stay in the browser
    livephish.ts         LivePhish via the relay (same platform as nugs)
    spotify.ts           PKCE login, Web API, Web Playback SDK + Spotify-app fallback
    youtube.ts           IFrame player; ytsearch.ts finds YouTube backups
    archive.ts           archive.org search + playback, Gizz Tapes lookups
    bandcamp.ts          Bandcamp's free streams, read by the server
    audio.ts             Shared <audio> element (keeps iOS playing between tracks)
    placeholders.ts      Apple Music slot (parked)
    index.ts             Registry + per-listener source order
  resolve/               Find the same performance on every service (artist + date + song)
  player/                Queue, cross-source handoff, lock-screen controls, Full show
  group/                 Group sign-in (group code + personal codes), push notifications
  store/playlists.ts     Shared playlists when in the group, local otherwise
  social/                Fires, comments, who's listened, group Favorites
  weekly/                Turns a weekly run's picks into a playlist
  components/            This Week, Browse, Playlists, Queue, Friends, Services, Now Playing
worker/                  Cloudflare Worker: nugs/LivePhish relay, Bandcamp + YouTube lookups,
                         and one SQLite Durable Object for the group, playlists, weekly
                         runs (its alarm is the schedule) and push
```

Tracks from a service you haven't connected show dimmed and get skipped, so a shared playlist still plays for someone who only has some of the services.

## Status

| Service | Status | Notes |
|---|---|---|
| Relisten | ✅ Working | Open API, no login. Streams from archive.org / phish.in. |
| Apple Music | Parked | MusicKit JS. Needs an Apple Developer account ($99/yr) to sign tokens. Anyone with a subscription can use it. |
| Spotify | ✅ Working | Search songs, artists and albums; artist pages (albums, singles, compilations) and album pages; Liked Songs and your playlists. Plays in the browser via the Web Playback SDK; if that can't start (some iPhones), it drives the Spotify app instead. Premium required. Dev-mode apps are capped at **5 allowlisted users**, added in the Spotify dashboard under User Management; past that, a friend can paste their own app's Client ID (per device). |
| nugs.net | ✅ Working | Search, artist shows, setlists, FLAC/AAC playback via the Cloudflare relay in `worker/`. Unofficial (mimics the nugs Android app), against their ToS, and will break when nugs changes things. |
| LivePhish | ✅ Working | Sign-in through the relay, browse by year with venue/date filter and setlists. ALAC on Safari, AAC elsewhere. Attached to every Phish-family pick and preferred over tapes when you're signed in. Unofficial, same caveats as nugs. |
| YouTube | ✅ Working | IFrame player in a small panel. Supports start/end times so one jam inside a full-show video can be a track. Must stay visible; stops when the phone locks. YouTube search adds backups for songs that only play on paid services (needs `YOUTUBE_API_KEY`). |
| archive.org | ✅ Working | Search by collection + date, or play any recording from its link. King Gizzard shows also check Gizz Tapes. |
| Bandcamp | ✅ Working | Free 128k streams, including full shows. No account needed. |

Browse has an **All** tab that searches every source at once, plus a tab per catalog (Relisten, nugs, LivePhish, Spotify).

## Roadmap

See **[ROADMAP.md](ROADMAP.md)**. The core is **This Week**: Setlist picks the week's standout live jams itself (Claude + web search, Mondays), adds a This Week in History pick, and drops a Side B of new artists on Thursdays. Friends fire, comment and see who's listened.

## Develop

```bash
npm install
npm run dev      # http://localhost:5173/setlist/
npm run build    # type-check + production build into dist/
```

### Spotify setup

1. Create an app at https://developer.spotify.com/dashboard (check **Web API** and **Web Playback SDK**).
2. Redirect URIs: `https://bfrish-glitch.github.io/setlist/` and, for local dev, `http://127.0.0.1:5173/setlist/` (Spotify rejects `localhost`; use the 127.0.0.1 address).
3. Put the Client ID in `src/config.ts`. It's public by design; there is no client secret.
4. Add each person under **User Management** (name + the email on their Spotify account). Max 5.

### Server setup

The relay in `worker/` deploys to Cloudflare from `.github/workflows/worker.yml` on any change under `worker/`. It needs two repo secrets: `CLOUDFLARE_API_TOKEN` ("Edit Cloudflare Workers" template) and `CLOUDFLARE_ACCOUNT_ID`. Its URL (`https://setlist-nugs.<subdomain>.workers.dev`) goes in `src/config.ts`. The relay part stores nothing: nugs and LivePhish passwords pass through once, and tokens live in each person's browser. Weekly picks need `ANTHROPIC_API_KEY` and YouTube search needs `YOUTUBE_API_KEY`, both repo secrets the workflow passes to Cloudflare. `RECOVERY_KEY` (set in Cloudflare) lets the owner sign back in from the welcome screen.

Every push to `main` deploys to GitHub Pages via `.github/workflows/deploy.yml`.

**Never commit secrets.** Spotify client IDs are fine to publish. The Apple Music private key (`.p8`) and any nugs credentials go in server environment variables only.
