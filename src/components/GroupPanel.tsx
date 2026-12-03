import { CodeEntry } from './Welcome';
import { disablePush, enablePush, usePushState } from '../group/push';
import { useEffect, useState } from 'react';
import { group, useGroup } from '../group/group';
import { FeedbackInbox, FeedbackSheet } from './Feedback';

function ago(ms?: number) {
  if (!ms) return '';
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 2) return 'active now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export function GroupPanel({ onStart, toast }: { onStart: () => void; onJoinCode: (code: string) => void; toast: (m: string) => void }) {
  const s = useGroup();
  const [initialized, setInitialized] = useState<boolean | null>(null);
  // A feedback ping opens the app at #feedback: go straight to the inbox.
  const [feedback, setFeedback] = useState<'send' | 'inbox' | null>(() => {
    if (location.hash !== '#feedback') return null;
    history.replaceState(null, '', location.pathname + location.search);
    return 'inbox';
  });

  useEffect(() => {
    const onHash = () => {
      if (location.hash !== '#feedback') return;
      history.replaceState(null, '', location.pathname + location.search);
      setFeedback('inbox');
      void group.refresh().catch(() => {});
    };
    window.addEventListener('hashchange', onHash);
    onHash();
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    if (s) void group.refresh().catch(() => {});
    else group.status().then((r) => setInitialized(r.initialized), () => setInitialized(null));
  }, [s?.token]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!s) {
    return (
      <div className="group-card">
        <div className="title">Friends group</div>
        {initialized === false ? (
          <>
            <p className="sub wrap">No group yet. Start one and you’ll get an invite link to send your friends.</p>
            <button className="primary small" onClick={onStart}>
              Start the group
            </button>
          </>
        ) : (
          <>
            <p className="sub wrap">
              You’re not in the group on this device. Type the group code from your invite, or your own sign-in code if you’ve joined
              before.
            </p>
            <CodeEntry onDone={toast} />
          </>
        )}
      </div>
    );
  }

  const link = group.inviteUrl();
  const share = async () => {
    if (!link) return;
    const text = `Join our Setlist group: the week's best live jams every Monday. Open this link on your phone. Your group code is ${s.joinCode ?? ''}.`;
    if (navigator.share) await navigator.share({ title: 'Setlist', text, url: link }).catch(() => {});
    else {
      await navigator.clipboard.writeText(link).catch(() => {});
      toast('Invite link copied');
    }
  };
  const owner = s.me.role === 'owner';

  return (
    <div className="group-card">
      <div className="group-head">
        <div>
          <div className="title">Friends group</div>
          <div className="sub">
            You’re{' '}
            <button
              className="link inline"
              onClick={() => {
                const n = prompt('Your name in the group', s.me.name);
                if (n?.trim()) void group.rename(n).catch((e) => toast(e.message));
              }}
            >
              {s.me.name}
            </button>
            {owner ? ' · owner' : ''}
          </div>
        </div>
        <button className="primary small" onClick={share} disabled={!link}>
          Invite friends
        </button>
      </div>

      <div className="members">
        {s.members.map((m) => (
          <div key={m.id} className="member">
            <span className="avatar">{m.name.slice(0, 1).toUpperCase()}</span>
            <span className="track-text">
              <span className="title">
                {m.name}
                {m.id === s.me.id ? ' (you)' : ''}
              </span>
              <span className="sub">{m.role === 'owner' ? 'owner · ' : ''}{ago(m.lastSeen)}</span>
            </span>
            {owner && m.id !== s.me.id && (
              <button
                className="icon danger"
                title="Remove from group"
                onClick={() => confirm(`Remove ${m.name} from the group?`) && void group.removeMember(m.id).catch((e) => toast(e.message))}
              >
                ✕
              </button>
            )}
          </div>
        ))}
      </div>

      <div className="codes">
        <div className="code-row">
          <span className="track-text">
            <span className="title">Your sign-in code</span>
            <span className="sub wrap">Type it on any phone or computer to be you again.</span>
          </span>
          <CopyCode code={s.me.signinCode} toast={toast} />
        </div>
        <div className="code-row">
          <span className="track-text">
            <span className="title">Group code</span>
            <span className="sub wrap">Friends type this to join. Invite friends sends it with the link.</span>
          </span>
          <CopyCode code={s.joinCode} toast={toast} />
        </div>
      </div>

      <NotifyRow toast={toast} />

      <div className="code-row feedback-row">
        <span className="track-text">
          <span className="title">{owner ? 'Feedback inbox' : 'Send feedback'}</span>
          <span className="sub wrap">
            {owner ? 'What the group sends you. You get a ping for each one.' : 'Bugs, ideas, jams we missed. Goes straight to the developer.'}
          </span>
        </span>
        <button className="small" onClick={() => setFeedback(owner ? 'inbox' : 'send')}>
          {owner ? 'Open' : 'Write'}
          {owner && !!s.unreadFeedback && <span className="tab-badge">{s.unreadFeedback}</span>}
        </button>
      </div>
      {feedback === 'send' && (
        <FeedbackSheet
          onClose={(m) => {
            setFeedback(null);
            if (m) toast(m);
          }}
        />
      )}
      {feedback === 'inbox' && owner && <FeedbackInbox onClose={() => setFeedback(null)} />}

      <div className="btns">
        {owner && (
          <button
            onClick={() =>
              confirm('Make a new group code? The old code and invite link stop working (people already in stay in).') &&
              void group.rotateInvite().then(() => toast('New group code ready'), (e) => toast(e.message))
            }
          >
            New group code
          </button>
        )}
        <button
          className="danger"
          onClick={() =>
            confirm(
              owner
                ? `Sign out on this device? Your sign-in code ${s.me.signinCode ?? ''} gets you back in, owner rights included.`
                : `Sign out on this device? Your sign-in code ${s.me.signinCode ?? ''} gets you back in.`,
            ) && group.leave()
          }
        >
          Sign out
        </button>
      </div>
    </div>
  );
}

function NotifyRow({ toast }: { toast: (m: string) => void }) {
  const [state, refresh] = usePushState();
  const [busy, setBusy] = useState(false);
  if (state === 'loading' || state === 'unsupported') return null;
  const copy: Record<string, string> = {
    'needs-install': 'To get a ping when a new week is up: tap Share, then Add to Home Screen, and open Setlist from there.',
    denied: 'Notifications are blocked for Setlist. Turn them on in your phone’s Settings.',
    off: 'Get a ping when a new week goes up.',
    on: 'On for this device. You’ll get a ping when a new week goes up.',
  };
  return (
    <div className="notify-row">
      <span className="track-text">
        <span className="title">Notifications</span>
        <span className="sub wrap">{copy[state]}</span>
      </span>
      {(state === 'off' || state === 'on') && (
        <button
          className={state === 'off' ? 'primary small' : 'small'}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              if (state === 'off') {
                await enablePush();
                toast('Notifications on. A test ping is on its way.');
              } else {
                await disablePush();
                toast('Notifications off for this device');
              }
            } catch (e) {
              toast(e instanceof Error ? e.message : 'Couldn’t change notifications');
            } finally {
              setBusy(false);
              refresh();
            }
          }}
        >
          {state === 'off' ? 'Turn on' : 'Turn off'}
        </button>
      )}
    </div>
  );
}

function CopyCode({ code, toast }: { code?: string; toast: (m: string) => void }) {
  if (!code) return null;
  return (
    <button
      className="code-chip"
      onClick={() =>
        navigator.clipboard.writeText(code).then(
          () => toast(`Copied ${code}`),
          () => toast(code),
        )
      }
    >
      {code}
    </button>
  );
}
