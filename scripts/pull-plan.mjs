// v1.49.0 (Builder queue item 25): how much of a message channel to read from GHL in this sync.
// Why: LFMP's Email channel holds ~10,000 mostly outbound campaign emails and only ~60 replies count. Reading all of it twice,
// 100 a page, took 11-16 minutes every 30 minutes and ran into GitHub's 15-minute job limit.
// A channel under BIG messages (every client firm) is always read in full, 100 a page, exactly as before, and leaves no state.
// A BIG channel is read in full once a day with bigger pages. In between, only messages newer than the last good read minus
// OVERLAP are asked for; the message log of the previous sync supplies everything older, so the counts are the same.
// State (details.enc.json, messageLog.pulls.<channel>): fullAt = last complete full read, triedAt = last full attempt,
// through = last complete read of any kind, size = messages in the last complete full read. Times and a count only.

const DAY = 864e5, HOUR = 36e5;
export const BIG = 1000;             // messages in the window
export const BIG_PAGE = 500;         // GHL allows 10-1000; 500 was the fastest on LFMP (16 Dec 2026: 195 s, 1000: 218 s, 100: 373 s)
export const FULL_EVERY = DAY;
export const FULL_RETRY = 3 * HOUR;  // a full read that didn't complete is tried again after this, not on every sync
export const OVERLAP = 2 * DAY;      // re-read, so late status changes and short answers are caught

// { mode: 'full' | 'recent', from: ms | null, limit, why }
export function planPull(prev, now) {
  const full = why => ({ mode: 'full', from: null, limit: prev?.size >= BIG ? BIG_PAGE : 100, why });
  const fullAt = Date.parse(prev?.fullAt), through = Date.parse(prev?.through), triedAt = Date.parse(prev?.triedAt);
  if (!Number.isFinite(fullAt) || !Number.isFinite(through) || fullAt > now || through > now) return full('first full read');
  if (!(prev.size >= BIG)) return full('small channel');
  const due = now - fullAt >= FULL_EVERY, triedLately = Number.isFinite(triedAt) && triedAt > fullAt && now - triedAt < FULL_RETRY;
  if (due && !triedLately) return full('once a day');
  return { mode: 'recent', from: through - OVERLAP, limit: 100, why: 'recent only' };
}

// The state to keep for the next sync, or null for a small or unavailable channel (nothing is kept, so it stays full).
export function nextPullState(prev, plan, { state, size }, now) {
  const at = new Date(now).toISOString(), ok = state === 'complete';
  if (state === 'unavailable') return null;
  if (plan.mode === 'full') {
    if (ok) return size >= BIG ? { fullAt: at, triedAt: at, through: at, size } : null;
    return prev?.fullAt ? { ...prev, triedAt: at } : null;   // keep the last good full read; never complete yet = full again
  }
  return ok ? { ...prev, through: at } : { ...prev };
}
