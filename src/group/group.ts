import { useSyncExternalStore } from 'react';
import { SERVER, appUrl } from '../config';

/**
 * The friends group: who you are, who else is in, and the invite link.
 * Your member token lives in this browser only.
 */

export interface Member {
  id: string;
  name: string;
  role: 'owner' | 'member';
  lastSeen?: number;
  /** Only on "me": the code that signs you in on any device. */
  signinCode?: string;
}

interface Session {
  token: string;
  me: Member;
  members: Member[];
  invite: string | null;
  /** The short group code friends type to join. */
  joinCode?: string;
  /** Owner only: feedback nobody has read yet. */
  unreadFeedback?: number;
}

const KEY = 'setlist.group.v1';

let session: Session | null = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null');
  } catch {
    return null;
  }
})();

const listeners = new Set<() => void>();
function set(next: Session | null) {
  session = next;
  if (next) localStorage.setItem(KEY, JSON.stringify(next));
  else localStorage.removeItem(KEY);
  listeners.forEach((l) => l());
}

export class ApiError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

export async function api<T>(path: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${SERVER}/api${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(session ? { 'X-Setlist-Token': session.token } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Can’t reach the Setlist server. Check your connection.');
  }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && session) set(null); // removed from the group, or token wiped
  if (!r.ok) throw new ApiError(j.error || `Server error ${r.status}`, r.status);
  return j as T;
}

type MeInfo = { me: Member; members: Member[]; invite: string | null; joinCode?: string; unreadFeedback?: number };
const fromInfo = (token: string, r: MeInfo): Session => ({
  token,
  me: r.me,
  members: r.members,
  invite: r.invite,
  joinCode: r.joinCode,
  unreadFeedback: r.unreadFeedback,
});

export const group = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  get: () => session,
  signedIn: () => session !== null,

  inviteUrl() {
    const code = session?.joinCode ?? session?.invite;
    return code ? `${appUrl()}#join=${code}` : null;
  },

  /**
   * One box for any code: a sign-in code signs you in as yourself; the group
   * code joins (the server asks for a name first). Pasted old links work too.
   */
  /** Owner locked out everywhere: sign in with the RECOVERY_KEY set in Cloudflare. */
  async recoverOwner(key: string) {
    const r = await api<MeInfo & { token: string }>('/recover', { key });
    set(fromInfo(r.token, r));
  },

  async useCode(code: string, name?: string): Promise<'signed-in' | 'need-name'> {
    const r = await api<(MeInfo & { token: string; kind: 'signed-in' }) | { kind: 'need-name' }>('/code', { code, name });
    if (r.kind === 'need-name') return 'need-name';
    set(fromInfo(r.token, r));
    return 'signed-in';
  },

  status: () => api<{ initialized: boolean }>('/status'),

  async create(name: string) {
    const r = await api<MeInfo & { token: string }>('/group/create', { name });
    set(fromInfo(r.token, r));
  },

  async join(invite: string, name: string) {
    const r = await api<MeInfo & { token: string }>('/join', { invite, name });
    set(fromInfo(r.token, r));
  },

  /** One-time link (15 minutes) that signs another device in as you, owner rights included. */
  async deviceLink(): Promise<string> {
    const r = await api<{ code: string }>('/device/link', {});
    return `${appUrl()}#device=${r.code}`;
  },

  async redeemDevice(code: string) {
    const r = await api<MeInfo & { token: string }>('/device/redeem', { code });
    set(fromInfo(r.token, r));
    return r.me;
  },

  sendFeedback: (text: string, context: string) => api<{ ok: true }>('/feedback', { text, context }),
  feedbackList: () =>
    api<{ items: { id: string; from: string; text: string; context: string | null; at: number; read: boolean }[] }>('/feedback/list'),
  async markFeedbackRead() {
    await api('/feedback/read', {});
    if (session) set({ ...session, unreadFeedback: 0 });
  },
  deleteFeedback: (id: string) => api('/feedback/delete', { id }),

  async refresh() {
    if (!session) return;
    const r = await api<MeInfo>('/me');
    if (session) set({ ...session, ...r });
  },

  async rename(name: string) {
    const r = await api<MeInfo>('/me/rename', { name });
    if (session) set({ ...session, ...r });
  },

  async rotateInvite() {
    const r = await api<MeInfo>('/invite/rotate', {});
    if (session) set({ ...session, ...r });
  },

  async removeMember(id: string) {
    const r = await api<MeInfo>('/members/remove', { id });
    if (session) set({ ...session, ...r });
  },

  leave() {
    set(null);
  },
};

export function useGroup() {
  return useSyncExternalStore(group.subscribe, group.get);
}

/** Invite code from a link like …/setlist/#join=abc123, removed from the URL once read. */
export function takeInviteFromUrl(): string | null {
  const m = /[#&]join=([\w-]+)/.exec(window.location.hash);
  if (!m) return null;
  window.history.replaceState(null, '', appUrl());
  return m[1];
}

/** Device code from a link like …/setlist/#device=abc123, removed from the URL once read. */
export function takeDeviceCodeFromUrl(): string | null {
  const m = /[#&]device=([\w-]+)/.exec(window.location.hash);
  if (!m) return null;
  window.history.replaceState(null, '', appUrl());
  return m[1];
}
