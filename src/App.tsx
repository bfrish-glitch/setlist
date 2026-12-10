import { useEffect, useState } from 'react';
import type { Track } from './types';
import { Browse } from './components/Browse';
import { ThisWeek } from './components/ThisWeek';
import { Playlists } from './components/Playlists';
import { Queue } from './components/Queue';
import { Services } from './components/Services';
import { NowPlaying } from './components/NowPlaying';
import { AddToPlaylist } from './components/AddToPlaylist';
import { handleSpotifyRedirect, spotify } from './sources/spotify';
import { youtube } from './sources/youtube';
import { NugsLogin } from './components/NugsLogin';
import { JoinSheet } from './components/GroupSheets';
import { group, takeDeviceCodeFromUrl, takeInviteFromUrl, useGroup } from './group/group';
import { InstallGuide, Welcome, shouldGuideInstall } from './components/Welcome';
import { autoPublishIfReady } from './weekly/weekly';
import { buildMyMoods } from './mood/mood';
import { reloadToLatest, useUpdateAvailable } from './update';
import { startListenTracking } from './social/social';

type Tab = 'week' | 'browse' | 'playlists' | 'queue' | 'services';

const Icon = ({ d }: { d: string }) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

// Queue isn't a tab any more: tap the song in the player bar to open it.
const tabs: { id: Tab; label: string; icon: string }[] = [
  { id: 'week', label: 'This Week', icon: 'M4 7h16v10H4zM8 7v10M16 11h0' },
  { id: 'browse', label: 'Browse', icon: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4' },
  { id: 'playlists', label: 'Playlists', icon: 'M4 6h12M4 12h12M4 18h8M19 15v6M16 18h6' },
  { id: 'services', label: 'Friends', icon: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20c0-3 3-5 6-5s6 2 6 5M16 5a3 3 0 0 1 0 6M18 15c2 .5 3 2.5 3 5' },
];

export default function App() {
  const [tab, setTab] = useState<Tab>(() => (location.hash === '#feedback' ? 'services' : 'week'));
  const [adding, setAddingState] = useState<{ tracks: Track[]; name?: string } | null>(null);
  const setAdding = (tracks: Track[], name?: string) => setAddingState({ tracks, name });
  const [toast, setToast] = useState<string | null>(null);
  const [nugsLogin, setNugsLogin] = useState<false | 'nugs' | 'livephish'>(false);
  const updateAvailable = useUpdateAvailable();
  const openNugsLogin = (service: 'nugs' | 'livephish' = 'nugs') => setNugsLogin(service);
  // undefined = closed, null = creating the group, string = joining with that invite code
  const [invite] = useState(() => takeInviteFromUrl());
  // iPhone Safari can't hand its sign-in to the home-screen app, so install first, then type the code there.
  const [guide, setGuide] = useState(() => !!invite && !group.signedIn() && shouldGuideInstall());
  const [joining, setJoining] = useState<string | null | undefined>(() => (invite && !guide ? invite : undefined));
  const session = useGroup();
  const [skipWelcome, setSkipWelcome] = useState(() => {
    try {
      return localStorage.getItem('setlist.welcome.skip') === '1';
    } catch {
      return false;
    }
  });
  const showWelcome = !session && !skipWelcome && !guide && joining === undefined;

  // Finish a Spotify login if we just came back from accounts.spotify.com.
  useEffect(() => {
    void handleSpotifyRedirect().then((msg) => {
      if (msg) {
        setToast(msg);
        if (msg === 'Spotify connected') setTab('browse');
      }
      void spotify.warmUp();
    });
    // Load the YouTube player in the background so the first video starts fast.
    const t = setTimeout(() => youtube.warmUp(), 3000);
    return () => clearTimeout(t);
  }, []);

  // Tapped a notification while the app was already open.
  useEffect(() => {
    const sw = navigator.serviceWorker;
    if (!sw) return;
    const onMsg = (e: MessageEvent) => {
      if (e.data?.type === 'open' && String(e.data.url).endsWith('#feedback')) {
        setTab('services');
        location.hash = 'feedback';
      }
    };
    sw.addEventListener('message', onMsg);
    return () => sw.removeEventListener('message', onMsg);
  }, []);

  // Opened a "use on another device" link: sign this device in as that person.
  useEffect(() => {
    const code = takeDeviceCodeFromUrl();
    if (!code) return;
    void group.redeemDevice(code).then(
      (me) => {
        setToast(`Signed in as ${me.name} on this device`);
        setTab('playlists');
      },
      (e) => setToast(e instanceof Error ? e.message : 'That device link didn’t work'),
    );
  }, []);

  // Mark shared songs as listened after 45 seconds of play.
  useEffect(() => {
    const stop = startListenTracking();
    return () => {
      stop();
    };
  }, []);

  // When the server has finished this week's picks, the first app to open builds the playlist.
  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== 'visible' || !group.signedIn()) return;
      void autoPublishIfReady((m) => setToast(m))
        .then((m) => m && setToast(m))
        // Then any mood mix of mine that finished while the app was closed.
        .then(() => buildMyMoods(undefined, (m) => setToast(m)))
        .then((m) => m && setToast(m));
    };
    const t = setTimeout(check, 2500);
    document.addEventListener('visibilitychange', check);
    const unsub = group.subscribe(check);
    return () => {
      clearTimeout(t);
      document.removeEventListener('visibilitychange', check);
      unsub();
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2200);
    return () => clearTimeout(t);
  }, [toast]);

  return (
    <div className="app">
      {updateAvailable && (
        <button className="update-bar" onClick={reloadToLatest}>
          A new version of Setlist is ready. Tap to update.
        </button>
      )}
      <main>
        {tab === 'week' && <ThisWeek onGoServices={() => setTab('services')} onOpenQueue={() => setTab('queue')} />}
        {/* Keep Browse mounted so you don't lose your place when switching tabs. */}
        <div hidden={tab !== 'browse'}>
          <Browse onAdd={setAdding} onNugsLogin={openNugsLogin} />
        </div>
        {tab === 'playlists' && <Playlists />}
        {tab === 'queue' && <Queue onAdd={setAdding} />}
        {tab === 'services' && (
          <Services
            onNugsLogin={openNugsLogin}
            onStartGroup={() => setJoining(null)}
            onJoinCode={(code) => setJoining(code)}
            toast={setToast}
          />
        )}
      </main>
      <footer>
        <NowPlaying onOpenQueue={() => setTab('queue')} />
        <nav className="tabs">
          {tabs.map((t) => (
            <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
              <span className="tab-icon">
                <Icon d={t.icon} />
              </span>
              {t.label}
            </button>
          ))}
        </nav>
      </footer>
      {adding && (
        <AddToPlaylist
          tracks={adding.tracks}
          suggestedName={adding.name}
          onClose={(msg) => {
            setAddingState(null);
            if (msg) setToast(msg);
          }}
        />
      )}
      {showWelcome && (
        <Welcome
          onStart={() => setJoining(null)}
          onSkip={() => {
            try {
              localStorage.setItem('setlist.welcome.skip', '1');
            } catch {
              /* private mode */
            }
            setSkipWelcome(true);
          }}
          onDone={(msg) => {
            setToast(msg);
            setTab('week');
          }}
        />
      )}
      {guide && invite && (
        <InstallGuide
          code={invite}
          onJoinHere={() => {
            setGuide(false);
            setJoining(invite);
          }}
          onClose={() => setGuide(false)}
        />
      )}
      {joining !== undefined && (
        <JoinSheet
          invite={joining}
          onClose={(msg) => {
            setJoining(undefined);
            if (msg) {
              setToast(msg);
              setTab(joining === null ? 'services' : 'playlists');
            }
          }}
        />
      )}
      {nugsLogin && (
        <NugsLogin
          service={nugsLogin}
          onClose={(msg) => {
            setNugsLogin(false);
            if (msg) setToast(msg);
          }}
        />
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
