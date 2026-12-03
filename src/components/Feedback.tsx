import { useEffect, useState } from 'react';
import { group } from '../group/group';
import { player } from '../player/engine';

/** What the person was doing, so a bug report makes sense without a follow-up text. */
function context() {
  const ua = navigator.userAgent;
  const device = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Other';
  const app = matchMedia('(display-mode: standalone)').matches ? 'home-screen app' : 'browser';
  const t = player.current;
  return [`${device} ${app}`, t ? `playing: ${t.artist} – ${t.title} (${t.source})` : ''].filter(Boolean).join(' · ');
}

export function FeedbackSheet({ onClose }: { onClose: (msg?: string) => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await group.sendFeedback(text, context());
      onClose('Thanks! Your feedback was sent.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t send that. Try again?');
      setBusy(false);
    }
  };
  return (
    <div className="sheet-backdrop" onClick={() => onClose()}>
      <div className="sheet feedback-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-title">Send feedback</div>
        <div className="feedback-body">
          <p className="sub wrap">Found a bug, want a feature, or have a jam we missed? It goes straight to the developer.</p>
          <textarea
            className="feedback-text"
            rows={5}
            autoFocus
            maxLength={4000}
            placeholder="What’s on your mind?"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          {error && <p className="error">{error}</p>}
          <div className="btns">
            <button onClick={() => onClose()}>Cancel</button>
            <button className="primary" disabled={busy || !text.trim()} onClick={() => void send()}>
              {busy ? 'Sending…' : 'Send'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

type Item = Awaited<ReturnType<typeof group.feedbackList>>['items'][number];

const when = (at: number) =>
  new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });

/** Owner only: everything the group has sent. */
export function FeedbackInbox({ onClose }: { onClose: () => void }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    group.feedbackList().then(
      (r) => {
        setItems(r.items);
        if (r.items.some((x) => !x.read)) void group.markFeedbackRead().catch(() => {});
      },
      (e) => setError(e.message),
    );
  }, []);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-title">Feedback</div>
        {error && <p className="error feedback-body">{error}</p>}
        {!items && !error && <p className="sub feedback-body">Loading…</p>}
        {items?.length === 0 && <p className="sub wrap feedback-body">Nothing yet. When someone sends feedback you’ll get a ping and it lands here.</p>}
        {items?.map((f) => (
          <div key={f.id} className={`feedback-item ${f.read ? '' : 'unread'}`}>
            <div className="feedback-meta">
              <b>{f.from}</b> · {when(f.at)}
              <button
                className="icon danger"
                title="Delete"
                onClick={() =>
                  confirm('Delete this feedback?') &&
                  void group.deleteFeedback(f.id).then(() => setItems((xs) => xs?.filter((x) => x.id !== f.id) ?? null))
                }
              >
                ✕
              </button>
            </div>
            <div className="feedback-msg">{f.text}</div>
            {f.context && <div className="sub feedback-ctx">{f.context}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}
