import { useEffect, useState } from 'react';
import { group } from '../group/group';
import { isIOS, standalone } from '../group/push';

/**
 * One box for any code. A sign-in code (BARRY-7K2Q) signs you in as yourself;
 * the group code (JAM-4821) joins, asking for your name. Old pasted links work too.
 */
export function CodeEntry({ initial = '', onDone }: { initial?: string; onDone: (msg: string) => void }) {
  const [code, setCode] = useState(initial);
  const [name, setName] = useState('');
  const [needName, setNeedName] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await group.useCode(code, needName ? name : undefined);
      if (r === 'need-name') setNeedName(true);
      else onDone(needName ? `Welcome in, ${name.trim()}` : `Signed in as ${group.get()?.me.name}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That didn’t work');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="code-entry" onSubmit={submit}>
      <input
        className="code-input"
        value={code}
        onChange={(e) => {
          setCode(e.target.value);
          setNeedName(false);
        }}
        placeholder="Your code"
        autoCapitalize="characters"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
      />
      {needName && (
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name (what friends will see)" maxLength={40} />
      )}
      {error && <div className="empty error">{error}</div>}
      <button className="primary" disabled={busy || !code.trim() || (needName && !name.trim())}>
        {busy ? 'One sec…' : needName ? 'Join the group' : 'Continue'}
      </button>
    </form>
  );
}

/** What a signed-out person sees: type a code, or start a group if none exists yet. */
export function Welcome({ onStart, onSkip, onDone }: { onStart: () => void; onSkip: () => void; onDone: (msg: string) => void }) {
  const [initialized, setInitialized] = useState<boolean | null>(null);
  useEffect(() => {
    group.status().then((r) => setInitialized(r.initialized), () => setInitialized(null));
  }, []);
  return (
    <div className="welcome">
      <div className="welcome-inner">
        <div className="welcome-logo">Setlist</div>
        <p className="welcome-tag">The week’s best live jams, picked every Monday.</p>
        {initialized === false ? (
          <>
            <p className="sub wrap">No group yet. Start one and you’ll get a code to send your friends.</p>
            <button className="primary" onClick={onStart}>
              Start the group
            </button>
          </>
        ) : (
          <>
            <CodeEntry onDone={onDone} />
            <p className="sub wrap welcome-hint">
              New here? Use the group code from your invite, like <b>JAM-4821</b>.<br />
              Already joined on another phone? Use your sign-in code, like <b>BARRY-7K2Q</b>. Anyone in the group can find theirs under
              Friends.
            </p>
          </>
        )}
        <button className="link small-link" onClick={onSkip}>
          Just look around
        </button>
        {initialized !== false && <OwnerRecovery onDone={onDone} />}
      </div>
    </div>
  );
}

/** Group owner signed out of every device: type the RECOVERY_KEY you set in Cloudflare. */
function OwnerRecovery({ onDone }: { onDone: (msg: string) => void }) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  if (!open)
    return (
      <button className="link small-link owner-recover" onClick={() => setOpen(true)}>
        Group owner and locked out?
      </button>
    );
  return (
    <form
      className="code-entry"
      onSubmit={async (e) => {
        e.preventDefault();
        setError(null);
        try {
          await group.recoverOwner(key);
          onDone(`Welcome back, ${group.get()?.me.name}`);
        } catch (err) {
          setError(err instanceof Error ? err.message : 'That didn’t work');
        }
      }}
    >
      <p className="sub wrap welcome-hint">
        In Cloudflare: Workers &amp; Pages → setlist-nugs → Settings → Variables and Secrets → add a secret named <b>RECOVERY_KEY</b>{' '}
        (any phrase, 12+ characters). Then type the same phrase here.
      </p>
      <input value={key} onChange={(e) => setKey(e.target.value)} placeholder="Recovery key" autoCapitalize="off" autoCorrect="off" />
      {error && <div className="empty error">{error}</div>}
      <button className="primary" disabled={key.trim().length < 12}>
        Sign in as owner
      </button>
    </form>
  );
}

const ShareIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3v12M7.5 7.5 12 3l4.5 4.5" />
    <path d="M5 11v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8" />
  </svg>
);

/**
 * iPhone, invite opened in Safari: install first, then join from the home-screen
 * app (Safari and the home-screen app don't share sign-ins).
 */
export function InstallGuide({ code, onJoinHere, onClose }: { code: string; onJoinHere: () => void; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet install-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-title">You’re invited to Setlist</div>
        <ol className="install-steps">
          <li>
            Tap <span className="share-chip"><ShareIcon /></span> Share at the bottom of Safari.
          </li>
          <li>
            Scroll down and tap <b>Add to Home Screen</b>, then <b>Add</b>.
          </li>
          <li>
            Open <b>Setlist</b> from your home screen and type this code:
            <div className="big-code">
              <span>{code}</span>
              <button
                className="small"
                onClick={() =>
                  navigator.clipboard.writeText(code).then(
                    () => setCopied(true),
                    () => {},
                  )
                }
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          </li>
        </ol>
        <p className="sub wrap">This way you get notifications when a new week drops.</p>
        <button className="link small-link" onClick={onJoinHere}>
          Skip that and join here in Safari
        </button>
      </div>
    </div>
  );
}

/** Invite opened in iPhone Safari (not the home-screen app)? Then guide the install first. */
export const shouldGuideInstall = () => isIOS() && !standalone();
