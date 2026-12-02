import { useState } from 'react';
import { nugs } from '../sources/nugs';
import { livephish } from '../sources/livephish';

/** Email + password sign-in for nugs.net or LivePhish (both go through our server once, never stored). */
export function NugsLogin({ onClose, service = 'nugs' }: { onClose: (msg?: string) => void; service?: 'nugs' | 'livephish' }) {
  const lp = service === 'livephish';
  const brand = lp ? 'LivePhish' : 'nugs.net';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await (lp ? livephish : nugs).login(email.trim(), password);
      onClose(`${brand} connected`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sheet-backdrop" onClick={() => !busy && onClose()}>
      <form className="sheet form-sheet" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="sheet-title">Sign in to {brand}</div>
        <div className="form-body">
          <input
            type="email"
            autoComplete="username"
            placeholder={`${brand} email`}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
          <input
            type="password"
            autoComplete="current-password"
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          {error && <div className="form-error">{error}</div>}
          <button className="primary pill-btn" disabled={busy || !email || !password}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
          <p className="fine">
            Your password goes straight to {brand} through Setlist’s server and is never saved. Setlist keeps only the
            login token {brand} sends back, in this browser.{lp ? ' Use your LivePhish account, not your nugs one.' : ''}
          </p>
        </div>
      </form>
    </div>
  );
}
