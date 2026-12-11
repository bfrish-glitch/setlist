import { useEffect, useRef, useState } from 'react';
import { MOOD_IDEAS, buildMyMoods, moodApi, type MoodInfo, type MoodRun } from '../mood/mood';

/** "Mood mix": type a brief, get a one-off playlist researched by the same curator as the weekly picks. */
export function MoodMix({ onOpen }: { onOpen: (playlistId: string) => void }) {
  const [info, setInfo] = useState<MoodInfo | null>(null);
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [building, setBuilding] = useState<string | null>(null);
  const [limitsOpen, setLimitsOpen] = useState(false);
  const [idea] = useState(() => MOOD_IDEAS[Math.floor(Math.random() * MOOD_IDEAS.length)]);
  const alive = useRef(true);

  const load = async () => {
    const next = await moodApi.info().catch(() => null);
    if (!alive.current || !next) return;
    setInfo(next);
    // My finished mix: build it right here, then show it.
    if (next.runs.some((r) => r.mine && r.status === 'ready')) {
      const msg = await buildMyMoods(next, setBuilding);
      setBuilding(null);
      if (msg && alive.current) setInfo(await moodApi.info().catch(() => next));
    }
  };

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, []);

  // Poll while one of mine is cooking.
  const waiting = info?.runs.some(
    (r) => r.mine && (r.status === 'queued' || r.status === 'running' || r.status === 'ready'),
  );
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => void load(), 10000);
    return () => clearInterval(t);
  }, [waiting]);

  if (!info) return null;
  const { config: cfg, usage, isOwner } = info;
  if (!isOwner && !cfg.members) return null;

  const start = async () => {
    const mood = text.trim();
    if (!mood) return;
    setSending(true);
    setErr(null);
    try {
      setInfo(await moodApi.run(mood));
      setText('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Couldn’t start it');
    } finally {
      setSending(false);
    }
  };

  const save = async (patch: Partial<MoodInfo['config']>) => {
    try {
      setInfo(await moodApi.save(patch));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Couldn’t save');
    }
  };

  const leftToday = isOwner ? null : Math.max(0, cfg.perDay - usage.mine);
  const recent = info.runs.slice(0, 4);

  return (
    <div className="pick mood-mix">
      <div className="mood-head">
        <b>Mood mix</b>
        <span className="sub">Describe it, get a playlist of live jams in a few minutes.</span>
      </div>
      <form
        className="fix-row"
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        <input
          value={text}
          maxLength={200}
          placeholder={`e.g. ${idea}`}
          onChange={(e) => setText(e.target.value)}
          disabled={sending || !!info.blocked}
        />
        <button className="primary small" disabled={sending || !text.trim() || !!info.blocked}>
          {sending ? '…' : 'Make it'}
        </button>
      </form>
      {(err || info.blocked) && <div className="warn">{err ?? info.blocked}</div>}
      <div className="sub">
        {leftToday != null && `${leftToday} left today · `}
        {cfg.perMonth > 0
          ? `${usage.month} of ${cfg.perMonth} used by the group this month`
          : `${usage.month} this month`}
        {isOwner && (
          <>
            {' · '}
            <button className="link inline" onClick={() => setLimitsOpen((o) => !o)}>
              {limitsOpen ? 'Done' : 'Limits'}
            </button>
          </>
        )}
      </div>
      {isOwner && limitsOpen && (
        <div className="weekly-form">
          <label className="check">
            <input type="checkbox" checked={cfg.members} onChange={(e) => void save({ members: e.target.checked })} />
            Friends can make mood mixes (about $1 each)
          </label>
          <div className="row-fields">
            <label>
              Per person a day
              <select value={cfg.perDay} onChange={(e) => void save({ perDay: Number(e.target.value) })}>
                {[1, 2, 3, 5].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Group a month
              <select value={cfg.perMonth} onChange={(e) => void save({ perMonth: Number(e.target.value) })}>
                {[10, 20, 40, 80, 0].map((n) => (
                  <option key={n} value={n}>
                    {n || 'No cap'}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      )}
      {building && <div className="sub">{building}</div>}
      {recent.length > 0 && (
        <div className="mood-runs">
          {recent.map((r) => (
            <MoodRow key={r.id} run={r} onOpen={onOpen} />
          ))}
        </div>
      )}
    </div>
  );
}

function MoodRow({ run, onOpen }: { run: MoodRun; onOpen: (id: string) => void }) {
  const state =
    run.status === 'queued' || run.status === 'running'
      ? 'cooking, 2–5 min'
      : run.status === 'ready'
        ? run.mine
          ? 'building…'
          : `ready when ${run.by} opens Setlist`
        : run.status === 'error'
          ? 'didn’t work'
          : null;
  const open = run.status === 'published' && run.playlistId;
  return (
    <div className="mood-run">
      <span className="track-text">
        <span className="title">{run.title ?? `“${run.mood}”`}</span>
        <span className="sub">
          {run.title ? `“${run.mood}” · ` : ''}
          {run.by}
          {state ? ` · ${state}` : open ? '' : ' · no recordings found'}
        </span>
      </span>
      {open && (
        <button className="small" onClick={() => onOpen(run.playlistId!)}>
          Open
        </button>
      )}
    </div>
  );
}
