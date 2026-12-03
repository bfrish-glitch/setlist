import { PlayIcon } from './Icons';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Track } from '../types';
import { spotify, spotifyApi, spotifyToTrack, type SpotifyAlbum, type SpotifyArtist, type SpotifyPlaylist } from '../sources/spotify';
import { useSourcesVersion } from '../sources/changes';
import { player, usePlayer } from '../player/engine';
import { ErrorBox, Header, Loading, TrackRow } from './common';
import { useAsync } from './useAsync';

type View =
  | { kind: 'home' }
  | { kind: 'liked' }
  | { kind: 'playlist'; playlist: SpotifyPlaylist }
  | { kind: 'artist'; artist: SpotifyArtist }
  | { kind: 'album'; album: SpotifyAlbum; from?: View };

export function SpotifyBrowse({
  onAdd,
  switcher,
  jump,
}: {
  onAdd: (t: Track[]) => void;
  switcher: ReactNode;
  jump?: { artist?: SpotifyArtist; album?: SpotifyAlbum; n: number } | null;
}) {
  useSourcesVersion();
  const [stack, setStack] = useState<View[]>([{ kind: 'home' }]);
  useEffect(() => {
    if (jump?.album) setStack([{ kind: 'home' }, { kind: 'album', album: jump.album }]);
    else if (jump?.artist) setStack([{ kind: 'home' }, { kind: 'artist', artist: jump.artist }]);
  }, [jump?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const view = stack[stack.length - 1];
  const setView = (v: View) => setStack((s) => [...s, v]);
  const home = () => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));

  const status = spotify.status();
  if (status !== 'ready')
    return (
      <>
        <Header title="Spotify" />
        {switcher}
        <div className="empty">
          {status === 'coming-soon' ? (
            spotify.statusNote()
          ) : (
            <>
              <p>Connect your Spotify Premium account to search and mix Spotify songs into playlists.</p>
              <button className="primary pill-btn" onClick={() => spotify.connect()}>
                Connect Spotify
              </button>
            </>
          )}
        </div>
      </>
    );

  if (view.kind === 'liked')
    return (
      <>
        <Header title="Liked Songs" onBack={home} />
        <TrackList load={spotifyApi.likedTracks} deps={['liked']} onAdd={onAdd} />
      </>
    );
  if (view.kind === 'artist') return <ArtistPage artist={view.artist} onBack={home} onAlbum={(album) => setView({ kind: 'album', album })} />;
  if (view.kind === 'album')
    return (
      <>
        <Header title={view.album.name} onBack={home} />
        <div className="sub album-sub">
          {view.album.artists.map((a) => a.name).join(', ')} · {view.album.release_date.slice(0, 4)} · {view.album.total_tracks} songs
        </div>
        <TrackList load={() => spotifyApi.albumTracks(view.album.id)} deps={[view.album.id]} onAdd={onAdd} />
      </>
    );
  if (view.kind === 'playlist')
    return (
      <>
        <Header title={view.playlist.name} onBack={home} />
        <TrackList load={() => spotifyApi.playlistTracks(view.playlist.id)} deps={[view.playlist.id]} onAdd={onAdd} />
      </>
    );
  return (
    <>
      <Header title="Spotify" />
      {switcher}
      <Home onAdd={onAdd} open={setView} />
    </>
  );
}

function Home({ onAdd, open }: { onAdd: (t: Track[]) => void; open: (v: View) => void }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<{ tracks: Track[]; artists: SpotifyArtist[]; albums: SpotifyAlbum[] } | null>(null);
  const [searchErr, setSearchErr] = useState<unknown>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const lists = useAsync(spotifyApi.myPlaylists, []);

  useEffect(() => {
    clearTimeout(timer.current);
    const needle = q.trim();
    if (needle.length < 2) {
      setResults(null);
      return;
    }
    timer.current = setTimeout(() => {
      spotifyApi.search(needle).then(
        (r) => {
          setSearchErr(null);
          setResults({ tracks: r.tracks.map(spotifyToTrack), artists: r.artists, albums: r.albums });
        },
        setSearchErr,
      );
    }, 300);
  }, [q]);

  return (
    <>
      <input
        className="search"
        placeholder="Search artists, albums, songs"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        enterKeyHint="search"
      />
      {searchErr != null && <ErrorBox error={searchErr} />}
      {results ? (
        <>
          {results.artists.length > 0 && (
            <>
              <div className="set-name">Artists</div>
              <div className="list">
                {results.artists.slice(0, 5).map((a) => (
                  <button key={a.id} className="row nav art-row" onClick={() => open({ kind: 'artist', artist: a })}>
                    <Thumb url={smallest(a.images)} round />
                    <span className="track-text">
                      <span className="title">{a.name}</span>
                      {a.genres?.length ? <span className="sub">{a.genres.slice(0, 3).join(', ')}</span> : null}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
          {results.albums.length > 0 && (
            <>
              <div className="set-name">Albums</div>
              <AlbumList albums={results.albums.slice(0, 6)} onAlbum={(album) => open({ kind: 'album', album })} showArtist />
            </>
          )}
          <div className="set-name">Songs</div>
          <Tracks tracks={results.tracks} onAdd={onAdd} />
        </>
      ) : (
        <div className="list">
          <button className="row nav" onClick={() => open({ kind: 'liked' })}>
            <span className="title">Liked Songs</span>
          </button>
          {lists.loading && <Loading what="your playlists" />}
          {lists.error != null && <ErrorBox error={lists.error} />}
          {(lists.data ?? []).map((p) => (
            <button key={p.id} className="row nav" onClick={() => open({ kind: 'playlist', playlist: p })}>
              <span className="track-text">
                <span className="title">{p.name}</span>
                <span className="sub">
                  {(p.items ?? p.tracks)?.total ?? ''} {p.owner?.display_name ? `· ${p.owner.display_name}` : ''}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

function TrackList({ load, deps, onAdd }: { load: () => Promise<import('../sources/spotify').SpotifyTrack[]>; deps: unknown[]; onAdd: (t: Track[]) => void }) {
  const { data, error, loading } = useAsync(async () => (await load()).map(spotifyToTrack), deps);
  return (
    <>
      {loading && <Loading what="songs" />}
      {error != null && <ErrorBox error={error} />}
      {data && data.length > 0 && (
        <div className="show-head">
          <div className="btns">
            <button className="primary" onClick={() => player.playQueue(data, 0)}>
              <PlayIcon size={14} /> Play all
            </button>
            <button onClick={() => onAdd(data)}>+ Add all to playlist</button>
          </div>
        </div>
      )}
      {data && <Tracks tracks={data} onAdd={onAdd} />}
    </>
  );
}

function Tracks({ tracks, onAdd }: { tracks: Track[]; onAdd: (t: Track[]) => void }) {
  const { queue, index } = usePlayer();
  const now = queue[index]?.sourceId;
  if (!tracks.length) return <div className="empty">No songs found.</div>;
  return (
    <div className="list">
      {tracks.map((t, i) => (
        <TrackRow
          key={t.key}
          track={t}
          active={now === t.sourceId}
          onPlay={() => player.playQueue(tracks, i)}
          actions={
            <>
              <button className="icon" title="Add to queue" onClick={() => player.enqueue([t])}>
                ⤓
              </button>
              <button className="icon" title="Add to playlist" onClick={() => onAdd([t])}>
                +
              </button>
            </>
          }
        />
      ))}
    </div>
  );
}

const smallest = (imgs?: { url: string; width: number }[]) =>
  imgs?.length ? ([...imgs].sort((a, b) => a.width - b.width).find((i) => i.width >= 64) ?? imgs[0]).url : undefined;

function Thumb({ url, round }: { url?: string; round?: boolean }) {
  return url ? <img className={`thumb ${round ? 'round' : ''}`} src={url} alt="" loading="lazy" /> : <span className={`thumb ${round ? 'round' : ''}`} />;
}

const KIND: Record<string, string> = { album: 'Albums', single: 'Singles & EPs', compilation: 'Compilations' };

function AlbumList({ albums, onAlbum, showArtist }: { albums: SpotifyAlbum[]; onAlbum: (a: SpotifyAlbum) => void; showArtist?: boolean }) {
  return (
    <div className="list">
      {albums.map((a) => (
        <button key={a.id} className="row nav art-row" onClick={() => onAlbum(a)}>
          <Thumb url={smallest(a.images)} />
          <span className="track-text">
            <span className="title">{a.name}</span>
            <span className="sub">
              {showArtist ? `${a.artists.map((x) => x.name).join(', ')} · ` : ''}
              {a.release_date.slice(0, 4)} · {a.total_tracks} song{a.total_tracks === 1 ? '' : 's'}
            </span>
          </span>
        </button>
      ))}
    </div>
  );
}

/** An artist's albums, singles and compilations (Spotify no longer offers top tracks to small apps). */
function ArtistPage({ artist, onBack, onAlbum }: { artist: SpotifyArtist; onBack: () => void; onAlbum: (a: SpotifyAlbum) => void }) {
  const { data, error, loading } = useAsync(() => spotifyApi.artistAlbums(artist.id), [artist.id]);
  const [q, setQ] = useState('');
  const groups = (['album', 'single', 'compilation'] as const)
    .map((k) => [k, (data ?? []).filter((a) => a.album_type === k && a.name.toLowerCase().includes(q.trim().toLowerCase()))] as const)
    .filter(([, list]) => list.length);
  return (
    <>
      <Header title={artist.name} onBack={onBack} />
      {(data?.length ?? 0) > 8 && <input className="search" placeholder="Filter albums (try “live”)" value={q} onChange={(e) => setQ(e.target.value)} />}
      {loading && <Loading what="albums" />}
      {error != null && <ErrorBox error={error} />}
      {data && !data.length && <div className="empty">No albums found.</div>}
      {groups.map(([k, list]) => (
        <div key={k}>
          <div className="set-name">{KIND[k]}</div>
          <AlbumList albums={list} onAlbum={onAlbum} />
        </div>
      ))}
    </>
  );
}
