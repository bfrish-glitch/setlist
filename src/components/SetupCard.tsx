import { useState } from 'react';
import { useGroup } from '../group/group';
import { enablePush, usePushState } from '../group/push';

const flag = (k: string) => {
  try {
    return localStorage.getItem(`setlist.setup.${k}`) === '1';
  } catch {
    return false;
  }
};
const setFlag = (k: string) => {
  try {
    localStorage.setItem(`setlist.setup.${k}`, '1');
  } catch {
    /* private mode */
  }
};

/** A short "get set up" checklist for new members. Hides itself once done. */
export function SetupCard({ onGoServices, toast }: { onGoServices: () => void; toast?: (m: string) => void }) {
  const g = useGroup();
  const [push, refreshPush] = usePushState();
  const [, bump] = useState(0);
  const [busy, setBusy] = useState(false);
  if (!g || flag('hidden') || push === 'loading') return null;

  const code = g.me.signinCode;
  const pushDone = push === 'on' || push === 'unsupported';
  const codeDone = flag('code') || !code;
  const musicDone = flag('music');
  if (pushDone && codeDone && musicDone) return null;

  const done = (k: string) => {
    setFlag(k);
    bump((n) => n + 1);
  };

  return (
    <div className="setup-card">
      <div className="setup-head">
        <b>Get set up</b>
        <button className="link small-link" onClick={() => done('hidden')}>
          Hide
        </button>
      </div>
      <div className={`setup-item ${pushDone ? 'done' : ''}`}>
        <span className="check">{pushDone ? '✓' : '1'}</span>
        <span className="track-text">
          <span className="title">Get a ping when a new week drops</span>
          {push === 'needs-install' && (
            <span className="sub wrap">First add Setlist to your Home Screen: tap Share in Safari, then Add to Home Screen. Open it from there.</span>
          )}
          {push === 'denied' && <span className="sub wrap">Notifications are blocked for Setlist. Turn them on in Settings.</span>}
        </span>
        {push === 'off' && (
          <button
            className="primary small"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await enablePush();
                toast?.('Notifications on. A test ping is on its way.');
              } catch (e) {
                toast?.(e instanceof Error ? e.message : 'Couldn’t turn them on');
              } finally {
                setBusy(false);
                refreshPush();
              }
            }}
          >
            Turn on
          </button>
        )}
      </div>
      {code && (
        <div className={`setup-item ${codeDone ? 'done' : ''}`}>
          <span className="check">{codeDone ? '✓' : '2'}</span>
          <span className="track-text">
            <span className="title">Save your sign-in code: <span className="nowrap">{code}</span></span>
            <span className="sub wrap">New phone or signed out? Type it in to be you again.</span>
          </span>
          {!codeDone && (
            <button
              className="small"
              onClick={() => {
                void navigator.clipboard.writeText(code).catch(() => {});
                toast?.(`Copied ${code}`);
                done('code');
              }}
            >
              Copy
            </button>
          )}
        </div>
      )}
      <div className={`setup-item ${musicDone ? 'done' : ''}`}>
        <span className="check">{musicDone ? '✓' : '3'}</span>
        <span className="track-text">
          <span className="title">Optional: connect nugs or Spotify</span>
          <span className="sub wrap">Everything plays free already. Connect a service you pay for to hear its versions.</span>
        </span>
        {!musicDone && (
          <span className="setup-btns">
            <button
              className="small"
              onClick={() => {
                done('music');
                onGoServices();
              }}
            >
              Set up
            </button>
            <button className="link small-link" onClick={() => done('music')}>
              Skip
            </button>
          </span>
        )}
      </div>
    </div>
  );
}
