// Sync status: what went wrong, where, and what to do about it.
// Shared by the sync workflow (scripts/update-status.mjs writes status/sync-status.json after
// every sync run) and the admin page (reads that file and shows the notification bell).
// No Node or browser APIs here, so both can import it.
//
// PRIVACY: status/sync-status.json is public (the repo and its Pages site are public). It holds
// only firm slugs, statuses, issue categories from the fixed lists below, GHL scope names,
// timestamps, counts and GitHub run links. cleanResult() and updateStatus() copy allow-listed
// fields only, so nothing else a sync script prints or returns can reach the file.

export const STALE_MIN = 45;                       // no successful sync for this long = an issue
export const SLOT_MIN = 30;                        // syncs run every 30 minutes
export const RESOLVED_KEEP = 50;                   // resolved issues kept in the file (the page shows 20)

// Failure categories. detail and area are short codes from fixed lists, never free text.
export const CATEGORIES = {
  token: 'GHL token rejected or expired',
  scope: 'Token missing a scope',
  ghl: 'GHL server or network error',
  config: 'Firm config error',
  pipeline: 'Pipeline not found',   // v1.30.0: a counted pipeline isn't in GHL (law firms count by pipeline ID)
  unknown: 'Unknown error',
};
const DETAILS = {
  token: ['rejected', 'missing-secret'],
  scope: ['missing'],
  ghl: ['server', 'rate-limit', 'network', 'bad-response', 'request-refused'],
  config: ['no-config', 'bad-config', 'no-location', 'bad-slug', 'secret-key-mismatch'],
  pipeline: ['not-found'],
  unknown: ['crash', 'no-result', 'timeout'],
};
export const AREAS = ['opportunities', 'contacts', 'users', 'locations', 'custom fields', 'calendars', 'calendar events', 'conversations', 'messages'];
export const SCOPE_NAMES = {
  'opportunities.readonly': 'View Opportunities', 'contacts.readonly': 'View Contacts', 'users.readonly': 'View Users',
  'locations.readonly': 'View Locations', 'locations/customFields.readonly': 'View Custom Fields', 'calendars.readonly': 'View Calendars',
  'calendars/events.readonly': 'View Calendar Events', 'conversations.readonly': 'View Conversations', 'conversations/message.readonly': 'View Conversation Messages',
};
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const RUN_RE = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+(\/job\/\d+)?$/;
const REASON_RE = /^[A-Za-z_ ]{1,24} \d{1,6} → \d{1,6}(, [A-Za-z_ ]{1,24} \d{1,6} → \d{1,6}){0,7}$/;   // "Call 63 → 16, SMS 9 → 2"

// Which area of GHL a path belongs to (for "while reading calendars").
export function areaForPath(path) {
  const p = String(path || '').split('?')[0];
  if (p.startsWith('/opportunities')) return 'opportunities';
  if (p.startsWith('/contacts')) return 'contacts';
  if (p.startsWith('/users')) return 'users';
  if (/^\/locations\/[^/]+\/customFields/.test(p)) return 'custom fields';
  if (p.startsWith('/locations')) return 'locations';
  if (p.startsWith('/calendars/events')) return 'calendar events';
  if (p.startsWith('/calendars')) return 'calendars';
  if (p.startsWith('/conversations/messages')) return 'messages';
  if (p.startsWith('/conversations')) return 'conversations';
  return null;
}

// ---------- sanitising ----------
const isoOr = v => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v) ? v : null);
const intOr = (v, d = 0) => (Number.isInteger(v) && v >= 0 && v < 1e7 ? v : d);
const runOr = v => (typeof v === 'string' && RUN_RE.test(v) ? v : null);
// The came-in-by breakdown: { last30, last90 } of fixed keys -> whole numbers; anything else dropped.
const NIP_KEYS = ['form', 'survey', 'chat', 'booking', 'call', 'sms', 'email', 'other', 'bulk', 'notLeadType', 'noInboundSignal'];
export function cleanBreakdown(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const w of ['last30', 'last90']) {
    const b = raw[w]; if (!b || typeof b !== 'object') return null;
    out[w] = Object.fromEntries(NIP_KEYS.map(k => [k, intOr(b[k])]));
  }
  return out;
}
// v1.28.0 drift guard: kpis.json sync.drift → whole numbers only, or null when there's nothing to flag.
export function cleanDrift(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const d = { stages: intOr(raw.stages), pipelinesNew: intOr(raw.pipelinesNew), pipelinesGone: intOr(raw.pipelinesGone) };
  return d.stages || d.pipelinesNew || d.pipelinesGone ? d : null;
}
// "3 stages not mapped", "1 new pipeline", … joined, for the bell and Slack.
export function driftText(i) {
  const parts = [];
  if (i.stages) parts.push(`${i.stages} stage${i.stages === 1 ? '' : 's'} not mapped`);
  if (i.pipelinesNew) parts.push(`${i.pipelinesNew} new pipeline${i.pipelinesNew === 1 ? '' : 's'}`);
  if (i.pipelinesGone) parts.push(`${i.pipelinesGone} pipeline${i.pipelinesGone === 1 ? '' : 's'} gone`);
  return parts.join(', ');
}
// A sync result file (written by sync.mjs) reduced to the allowed fields and values.
export function cleanResult(raw, slug) {
  if (!raw || typeof raw !== 'object' || raw.slug !== slug) return null;
  if (raw.ok === true) { const nip = cleanBreakdown(raw.notInPipeline); return { slug, ok: true, at: isoOr(raw.at), ...(nip ? { notInPipeline: nip } : {}) }; }
  const category = Object.hasOwn(CATEGORIES, raw.category) ? raw.category : 'unknown';
  const detail = DETAILS[category].includes(raw.detail) ? raw.detail : DETAILS[category][0];
  const out = { slug, ok: false, at: isoOr(raw.at), category, detail };
  if (AREAS.includes(raw.area)) out.area = raw.area;
  if (category === 'scope') out.scopes = [...new Set((Array.isArray(raw.scopes) ? raw.scopes : []).filter(s => Object.hasOwn(SCOPE_NAMES, s)))];
  if (category === 'scope' && !out.scopes.length) { out.category = 'unknown'; out.detail = 'crash'; delete out.scopes; }
  if (category === 'pipeline') out.missing = Math.max(1, intOr(raw.missing, 1));   // a count only (names stay in config.json)
  return out;
}

// ---------- the status file ----------
export const emptyStatus = () => ({ version: 1, updatedAt: null, lastRun: null, syncChain: { value: 'on', offSince: null }, lastAnySuccessAt: null, firms: {}, open: [], resolved: [] });

// Builds the next status file after a sync run.
//   prev        the previous status (or null)
//   attempted   slugs this run tried to sync (the matrix), plus planProblems' slugs
//   results     { slug: raw result | null }   null = the job left no result (crashed / cancelled)
//   syncFlags   { slug: kpis.json "sync" block }   for firms that synced (held / incomplete)
//   planProblems [{ slug, detail }]           firms the plan step skipped (config errors)
//   syncChain   'on' | 'off'                   the SYNC_CHAIN variable as this run saw it
export function updateStatus(prev, { now, runUrl, event, chained, attempted = [], results = {}, syncFlags = {}, planProblems = [], syncChain = 'on' }) {
  const at = new Date(now).toISOString();
  const s = prev && prev.version === 1 ? JSON.parse(JSON.stringify(prev)) : emptyStatus();
  const run = runOr(runUrl);
  const resolve = (issue, extra = {}) => s.resolved.unshift({ ...issue, ...extra, resolvedAt: at, resolvedRunUrl: run });
  const staleAfter = iso => new Date(Date.parse(iso) + STALE_MIN * 60e3).toISOString();
  const hadAnySuccess = s.lastAnySuccessAt;
  let anySuccess = false;

  const problems = new Map(planProblems.filter(p => SLUG_RE.test(p?.slug || '')).map(p => [p.slug, cleanResult({ slug: p.slug, ok: false, category: 'config', detail: p.detail }, p.slug)]));
  const slugs = [...new Set([...attempted, ...problems.keys()])].filter(x => SLUG_RE.test(x));
  for (const slug of slugs) {
    const res = problems.get(slug) || cleanResult(results[slug], slug) || { slug, ok: false, category: 'unknown', detail: 'no-result' };
    const f = s.firms[slug] || { status: 'ok', lastAttemptAt: null, lastSuccessAt: null, lastRunUrl: null, failStreak: 0 };
    const current = [];   // issues this run says the firm has
    if (!res.ok) {
      current.push({ kind: 'failed', category: res.category, detail: res.detail, ...(res.area ? { area: res.area } : {}), ...(res.scopes ? { scopes: res.scopes } : {}), ...(res.missing ? { missing: res.missing } : {}) });
    } else {
      const flags = syncFlags[slug] || {};
      if (intOr(flags.holds) > 0) current.push({ kind: 'held', count: intOr(flags.holds), since: isoOr(flags.heldSince), reason: REASON_RE.test(flags.reason || '') ? flags.reason : null });
      else if (flags.incomplete) current.push({ kind: 'incomplete', since: isoOr(flags.incompleteSince), reason: REASON_RE.test(flags.reason || '') ? flags.reason : null });
      const d = cleanDrift(flags.drift);
      if (d) current.push({ kind: 'unmapped', ...d });
    }
    const mine = s.open.filter(i => i.slug === slug);
    s.open = s.open.filter(i => i.slug !== slug);
    for (const c of current) {
      const id = `${slug}:${c.kind}`, old = mine.find(i => i.id === id);
      const { since, ...fields } = c;
      s.open.push({
        id, slug, ...fields,
        firstSeen: old?.firstSeen || since || at, lastSeen: at,
        count: c.kind === 'held' ? c.count : (old?.count || 0) + 1,
        runUrl: run || old?.runUrl || null,
      });
    }
    for (const old of mine) if (!current.some(c => `${slug}:${c.kind}` === old.id)) resolve(old);
    if (res.ok) {
      // It had gone 45+ minutes without a good sync: record that it's over.
      if (f.lastSuccessAt && now - Date.parse(f.lastSuccessAt) > STALE_MIN * 60e3 && !mine.some(i => i.kind === 'failed'))
        resolve({ id: `${slug}:stale`, slug, kind: 'stale', firstSeen: staleAfter(f.lastSuccessAt), lastSeen: at, count: Math.floor((now - Date.parse(f.lastSuccessAt)) / (SLOT_MIN * 60e3)), runUrl: null });
      f.lastSuccessAt = at; f.failStreak = 0; anySuccess = true;
    } else f.failStreak = intOr(f.failStreak) + 1;
    f.status = !res.ok ? 'failed' : current.some(c => c.kind === 'held') ? 'held' : 'ok';
    f.lastAttemptAt = at; f.lastRunUrl = run || f.lastRunUrl || null;
    // Came-in-by counts from the latest sync that checked contacts (a held or failed sync keeps the last ones).
    const nip = (res.ok && res.notInPipeline) || cleanBreakdown(f.notInPipeline);
    s.firms[slug] = { status: f.status, lastAttemptAt: f.lastAttemptAt, lastSuccessAt: isoOr(f.lastSuccessAt), lastRunUrl: runOr(f.lastRunUrl), failStreak: intOr(f.failStreak), ...(nip ? { notInPipeline: nip } : {}) };
  }

  // System-wide: the chain switch, and gaps with no sync at all.
  const chainOff = String(syncChain || '').trim().toLowerCase() === 'off';
  if (chainOff && s.syncChain.value !== 'off') s.syncChain = { value: 'off', offSince: at };
  else if (!chainOff && s.syncChain.value === 'off') { resolve({ id: 'system:chain-off', slug: null, kind: 'chain-off', firstSeen: s.syncChain.offSince, lastSeen: at, count: 0, runUrl: null }); s.syncChain = { value: 'on', offSince: null }; }
  if (anySuccess) {
    if (hadAnySuccess && now - Date.parse(hadAnySuccess) > STALE_MIN * 60e3)
      resolve({ id: 'system:no-sync', slug: null, kind: 'no-sync', firstSeen: staleAfter(hadAnySuccess), lastSeen: at, count: Math.floor((now - Date.parse(hadAnySuccess)) / (SLOT_MIN * 60e3)), runUrl: null });
    s.lastAnySuccessAt = at;
  }
  s.resolved = s.resolved.slice(0, RESOLVED_KEEP);
  s.updatedAt = at;
  s.lastRun = { at, url: run, event: ['schedule', 'workflow_dispatch'].includes(event) ? event : null, chained: !!chained };
  return s;
}

// ---------- is the sync chain alive? (the admin page's "chain stopped" check) ----------
// links: sync-chain.yml runs, syncs: sync.yml runs (GitHub API objects, newest first); now: ms.
// Alive when a chain link is waiting, a link ended under 5 minutes ago (its sync may not be listed yet), or the LAST sync
// run is still queued or running on GitHub (a link ends once it has started its sync; the next link starts when that sync
// ends). That last case counts for CHAIN_HOLD_MIN at most: on 16 Nov 2026 GitHub sat on a queued sync for an hour, which
// is not a stopped chain, but a sync waiting more than 2 hours is worth raising anyway.
export const CHAIN_HOLD_MIN = 120;
export function chainAlive({ links = [], syncs = [], now }) {
  if (links.some(r => r.status !== 'completed')) return true;
  const last = links[0];
  if (last?.status === 'completed' && now - Date.parse(last.updated_at) < 5 * 60e3) return true;
  const s = syncs[0];
  if (s && s.status !== 'completed') return now - Date.parse(s.created_at) < CHAIN_HOLD_MIN * 60e3;
  return false;
}

// ---------- open issues, as the admin page shows them ----------
// status: the file (or null); firms: firms/index.json; kpis: { slug: kpis.json summary { generatedAt, sync } };
// chain: { value: 'on'|'off', waiting: true|false|null (null = unknown), lastLinkAt, lastLinkUrl }
export function openIssues(status, { now, firms = [], kpis = {}, chain = {} }) {
  firms = firms.filter(f => !f?.offboarded);   // v1.47.0 (Builder queue item 22): offboarded firms aren't synced, so never "stale"
  const st = status && status.version === 1 ? status : emptyStatus();
  const known = new Set(firms.map(f => f.slug));
  const out = st.open.filter(i => known.has(i.slug)).map(i => ({ ...i }));
  const has = (slug, kind) => out.some(i => i.slug === slug && i.kind === kind);
  const lastGood = {};
  for (const f of firms) {
    const k = kpis[f.slug], fs = st.firms[f.slug];
    // Firms the status file hasn't seen yet (or older data): fall back to the published kpis.json.
    if (k?.sync?.holds > 0 && !has(f.slug, 'held') && !has(f.slug, 'failed')) out.push({ id: `${f.slug}:held`, slug: f.slug, kind: 'held', count: k.sync.holds, firstSeen: k.sync.heldSince || k.sync.checkedAt, lastSeen: k.sync.checkedAt, reason: k.sync.reason || null, runUrl: fs?.lastRunUrl || null });
    else if (k?.sync?.incomplete && !k?.sync?.holds && !has(f.slug, 'incomplete') && !has(f.slug, 'failed')) out.push({ id: `${f.slug}:incomplete`, slug: f.slug, kind: 'incomplete', count: 1, firstSeen: k.sync.incompleteSince || k.sync.checkedAt, lastSeen: k.sync.checkedAt, reason: k.sync.reason || null, runUrl: fs?.lastRunUrl || null });
    const dr = cleanDrift(k?.sync?.drift);
    if (dr && !has(f.slug, 'unmapped')) out.push({ id: `${f.slug}:unmapped`, slug: f.slug, kind: 'unmapped', ...dr, count: 1, firstSeen: k.sync.checkedAt || k.generatedAt, lastSeen: k.sync.checkedAt || k.generatedAt, runUrl: fs?.lastRunUrl || null });
    const times = [fs?.lastSuccessAt, k?.sync?.checkedAt, k?.generatedAt].map(t => Date.parse(t)).filter(Number.isFinite);
    lastGood[f.slug] = times.length ? Math.max(...times) : null;
  }
  const goods = Object.values(lastGood).filter(Number.isFinite);
  const lastAny = Math.max(Date.parse(st.lastAnySuccessAt) || 0, ...(goods.length ? goods : [0]));
  const stale = t => t && now - t > STALE_MIN * 60e3;
  const slots = t => Math.floor((now - t) / (SLOT_MIN * 60e3));
  const isoAt = t => new Date(t).toISOString();
  const nowIso = isoAt(now);

  // System-wide
  if (chain.value === 'off') out.push({ id: 'system:chain-off', slug: null, kind: 'chain-off', firstSeen: st.syncChain?.offSince || nowIso, lastSeen: nowIso, count: 0, runUrl: null, source: chain.source || null });
  else if (chain.waiting === false) out.push({ id: 'system:no-link', slug: null, kind: 'no-link', firstSeen: chain.lastLinkAt || nowIso, lastSeen: nowIso, count: 0, runUrl: chain.lastLinkUrl || null });
  const noSync = firms.length && lastAny && stale(lastAny);
  if (noSync) out.push({ id: 'system:no-sync', slug: null, kind: 'no-sync', firstSeen: isoAt(lastAny + STALE_MIN * 60e3), lastSeen: nowIso, count: slots(lastAny), lastGood: isoAt(lastAny), runUrl: st.lastRun?.url || null });
  // Per firm: no good sync in 45 minutes (unless it's already listed as failing, or nothing synced at all)
  if (!noSync) for (const f of firms) {
    const t = lastGood[f.slug];
    if (t && stale(t) && !has(f.slug, 'failed')) out.push({ id: `${f.slug}:stale`, slug: f.slug, kind: 'stale', firstSeen: isoAt(t + STALE_MIN * 60e3), lastSeen: nowIso, count: slots(t), lastGood: isoAt(t), runUrl: st.firms[f.slug]?.lastRunUrl || null });
  }
  const rank = i => (i.slug ? 1 : 0);   // system issues first, then newest first
  return out.sort((a, b) => rank(a) - rank(b) || Date.parse(b.firstSeen) - Date.parse(a.firstSeen));
}

// OK / Held / Failed for a firm's row.
export function firmState(issues, slug) {
  if (issues.some(i => i.slug === slug && i.kind === 'failed')) return 'failed';
  if (issues.some(i => i.slug === slug && i.kind === 'held')) return 'held';
  return 'ok';
}

// Counts in the bell's badge and the tab title? A hold is only a notice (it usually clears on the
// next sync); it counts once it becomes the published "may be incomplete" note.
// v1.28.0: "stages not mapped" is an amber notice too (it goes to Slack, see kpi-alerts.mjs, but not in the badge).
export const inBadge = i => i.kind !== 'held' && i.kind !== 'unmapped';

// The key "Mark as seen" remembers: a new occurrence of the same problem shows again.
export const seenKey = i => `${i.id}@${i.firstSeen}`;

// ---------- plain-English text ----------
// Returns { title, what, steps: [html], actions: [codes] }. esc() escapes text for HTML.
// ctx: { firm: { name, locationId }, subAccount, lastGood (ISO), when(iso) -> "2:15 PM, Nov 2", repo }
export function describeIssue(i, ctx = {}) {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const when = ctx.when || (x => x);
  const sub = ctx.subAccount ? `<b>${esc(ctx.subAccount)}</b>` : 'the firm\'s sub-account';
  const key = ctx.secretKey ? `<span class="mono">GHL_TOKEN_${esc(ctx.secretKey)}</span>` : 'the firm\'s token secret';
  const last = ctx.lastGood ? when(ctx.lastGood) : null;
  const keeps = last ? `The dashboard still shows the numbers from ${esc(last)}.` : 'The dashboard keeps its last numbers.';
  const scopeNames = (i.scopes || []).map(s => SCOPE_NAMES[s] || s);
  const list = names => names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] || '';
  const fixGhl = `Press <b>Fix in GHL</b>. It opens Settings → Private Integrations in ${sub}.`;
  const resyncClears = 'Press <b>Re-sync</b>. This issue clears as soon as a sync succeeds.';
  const area = i.area ? ` while reading ${esc(i.area)}` : '';
  const keeperNote = 'The token keeper (Actions → <b>Token keeper</b>) refreshes app tokens every hour.';
  switch (i.kind) {
    case 'failed':
      switch (i.category) {
        case 'token':
          if (ctx.tokenSource === 'app') return {
            title: 'App token rejected or missing',
            what: `This firm uses the <b>LFMP LeadPro Connector</b> app token, and GHL refused it (or ${key} is empty). It is replaced automatically every hour, so it has probably expired because the token keeper hasn't run. ${keeps}`,
            steps: ['Check the system issues at the top of this list first (keeper not running, re-connect needed).', 'Press <b>Run token keeper</b>. It mints a fresh token for this firm, then press <b>Re-sync</b>.', 'If the keeper says the app isn\'t installed on this sub-account, see that issue.'],
            actions: ['keeper', 'resync', 'run', 'firm'] };
          if (i.detail === 'missing-secret') return {
            title: 'GHL token not set',
            what: `The GitHub secret ${key} is empty or missing, so the sync couldn't start. ${keeps}`,
            steps: [fixGhl, 'Open the <b>LeadPro KPI Scorecard</b> integration and copy its token, or create a new one with the 9 read-only scopes.', 'Press <b>Update token</b> and paste it. A sync starts straight away and this issue clears when it succeeds.'],
            actions: ['ghl', 'token', 'run', 'firm'] };
          return {
            title: 'GHL token rejected',
            what: `GoHighLevel refused this firm's token on every check, so the sync stopped. The token was probably deleted, regenerated or revoked in GHL, or it belongs to a different sub-account. ${keeps}`,
            steps: [fixGhl, 'Create a new private integration token called <b>LeadPro KPI Scorecard</b> with the 9 read-only scopes (or regenerate the existing one) and copy it.', 'Press <b>Update token</b> and paste the new token. A sync starts straight away and this issue clears when it succeeds.'],
            actions: ['ghl', 'token', 'resync', 'run', 'firm'] };
        case 'scope':
          return {
            title: `Token missing a scope: ${list(scopeNames)}`,
            what: `GHL refused part of the sync because the token doesn't have <b>${esc(list(scopeNames))}</b>. The sync stopped so the dashboard doesn't publish numbers with gaps. ${keeps}`,
            steps: [fixGhl, `Edit the <b>LeadPro KPI Scorecard</b> integration and tick <b>${esc(list(scopeNames))}</b>. The token stays the same, so nothing needs updating here.`, resyncClears],
            actions: ['ghl', 'resync', 'run', 'firm'] };
        case 'ghl': {
          const how = { server: 'kept returning server errors', 'rate-limit': 'kept rate-limiting the sync', network: "couldn't be reached", 'bad-response': 'sent responses the sync couldn\'t read', 'request-refused': 'refused a request' }[i.detail] || 'kept failing';
          return {
            title: 'GHL server or network error',
            what: `GoHighLevel ${how}${area}, even after 3 retries. The firm's setup is probably fine; this is usually temporary. ${keeps}`,
            steps: ['Nothing to do if the next sync (every 30 minutes) succeeds. This issue clears by itself.', 'If it keeps happening for more than an hour, press <b>Re-sync</b>, then <b>View run on GitHub</b> and read the red step.', 'If every firm shows this, GHL is probably having an outage. Wait and check again later.'],
            actions: ['resync', 'run', 'firm'] };
        }
        case 'pipeline':
          return {
            title: 'Pipeline not found',
            what: `${i.missing > 1 ? `<b>${i.missing}</b> pipelines` : 'A pipeline'} this firm's scorecard counts ${i.missing > 1 ? 'are' : 'is'} no longer in GHL (deleted, or the scorecard was set up before pipelines were counted by ID and the pipeline was renamed). The sync skipped this firm rather than show 0 leads. ${keeps}`,
            steps: ['Press <b>Edit mapping</b>, then <b>Re-read GHL</b>. Tick the pipeline(s) to count and press <b>Save mapping</b>.', 'This clears as soon as the next sync finds every counted pipeline.'],
            actions: ['map', 'run', 'firm'] };
        case 'config': {
          const what = {
            'no-config': `The firm's settings file <span class="mono">firms/${esc(i.slug)}/config.json</span> is missing.`,
            'bad-config': `The firm's settings file <span class="mono">firms/${esc(i.slug)}/config.json</span> isn't valid JSON.`,
            'no-location': 'The firm\'s settings have no GHL location ID.',
            'bad-slug': 'The firm\'s folder name in <span class="mono">firms/index.json</span> isn\'t valid.',
            'secret-key-mismatch': 'The secret name in <span class="mono">firms/index.json</span> doesn\'t match this firm, so it was skipped (a safety check: a firm can never use another firm\'s token).',
          }[i.detail] || 'The firm\'s settings have a problem.';
          return {
            title: 'Firm config error',
            what: `${what} The sync skipped this firm. ${keeps}`,
            steps: ['Press <b>View run on GitHub</b> and read the warning at the top of the run.', `Fix the file in the repo (<b>Edit mapping</b> rewrites <span class="mono">config.json</span>; the location ID is in <span class="mono">firms/index.json</span>).`, resyncClears],
            actions: ['run', 'resync', 'firm'] };
        }
        default:
          if (i.detail === 'timeout') return {   // v1.49.0: the sync stopped itself before GitHub's limit
            title: 'Sync took too long',
            what: `GoHighLevel answered so slowly that this firm's sync reached its time limit and stopped. ${keeps}`,
            steps: ['Nothing to do if the next sync (every 30 minutes) succeeds. This issue clears by itself.', 'If it keeps happening for more than an hour, press <b>View run on GitHub</b> and read the "Time" line.'],
            actions: ['resync', 'run', 'firm'] };
          return {
            title: 'Sync failed (unknown error)',
            what: `The sync stopped with an error this page doesn't recognise${i.detail === 'no-result' ? ' (the job ended without reporting back, e.g. it was cancelled or timed out)' : ', probably a bug in the sync script'}. ${keeps}`,
            steps: ['Press <b>View run on GitHub</b> and read the log of the red step.', 'Press <b>Re-sync</b> once to rule out a one-off.', 'If it fails again, send the run link to whoever maintains the scorecards.'],
            actions: ['run', 'resync', 'firm'] };
      }
    case 'held':
      return {
        title: 'Holding previous numbers',
        what: `GHL returned clearly fewer calls or messages than the last sync${i.reason ? ` (${esc(i.reason)})` : ''}, so the dashboard keeps showing the previous numbers. Hold ${i.count} of 3.`,
        steps: ['Nothing to do: the next sync usually brings the full numbers back and this clears by itself.', 'After 3 holds the new numbers publish anyway, and the dashboard shows a "may be incomplete" note.', 'To try again sooner, press <b>Re-sync</b>.'],
        actions: ['resync', 'run', 'firm'] };
    case 'incomplete':
      return {
        title: 'Dashboard shows the "may be incomplete" note',
        what: `Numbers published after 3 holds${i.reason ? ` (${esc(i.reason)})` : ''}, so the dashboard tells the firm that call and message numbers may read low.`,
        steps: ['Nothing to do: the note clears once counts are back near their earlier level, or after 24 hours.', 'To try for a complete pull sooner, press <b>Re-sync</b>.'],
        actions: ['resync', 'run', 'firm'] };
    case 'stale':
      return {
        title: `No successful sync in ${fmtMinutes(ctx.now, i.lastGood)}`,
        what: `This firm's last successful sync was ${esc(when(i.lastGood))}. Syncs should run every 30 minutes.`,
        steps: ['Check the system issues at the top of this list first, if there are any.', 'Press <b>Re-sync</b>.', 'If the Re-sync fails, press <b>View run on GitHub</b> and read the red step.'],
        actions: ['resync', 'run', 'firm'] };
    case 'chain-off':
      return {
        title: 'Sync chain is off (SYNC_CHAIN = off)',
        what: `The repo variable <span class="mono">SYNC_CHAIN</span> is <b>off</b>, so syncs only run when GitHub's backup schedule fires, which it often skips. Dashboards may go hours without updating.${i.source === 'status' ? ' (As recorded by the last sync run.)' : ''}`,
        steps: ['If you didn\'t turn it off on purpose, press <b>Open variables</b> and set <span class="mono">SYNC_CHAIN</span> to <b>on</b> (or run <span class="mono">gh variable set SYNC_CHAIN --body on</span>).', 'Press <b>Restart chain</b>. It waits for the next :07 or :37 and syncs every firm, then keeps going every 30 minutes.'],
        actions: ['variables', 'restart'] };
    case 'no-link':
      return {
        title: 'Sync chain has stopped',
        what: `No link of the sync chain is waiting for the next :07 or :37 slot, and no chained sync is running, so the next sync depends on GitHub's backup schedule, which it often skips.${i.firstSeen ? ` The last link ended ${esc(when(i.firstSeen))}.` : ''}`,
        steps: ['Press <b>Restart chain</b>. It starts a new link that waits for the next slot.', 'If it stops again, press <b>View run on GitHub</b> to see why the last link ended.'],
        actions: ['restart', 'run'] };
    case 'no-sync':
      return {
        title: `No firm has synced in ${fmtMinutes(ctx.now, i.lastGood)}`,
        what: `The last successful sync of any firm was ${esc(when(i.lastGood))}. Syncs should run every 30 minutes, so every dashboard is out of date.`,
        steps: ['Fix any other system issue in this list first (chain off or stopped).', 'Press <b>Sync all firms now</b>.', 'If that fails too, press <b>View run on GitHub</b>. If GitHub Actions is having an outage, wait and try again.'],
        actions: ['sync-all', 'restart', 'run'] };
    case 'keeper-stale':
      return {
        title: i.lastGood ? `Token keeper hasn't run in ${fmtMinutes(ctx.now, i.lastGood)}` : 'Token keeper hasn\'t run yet',
        what: `Firms that use the app token need a fresh token at least once a day. ${i.lastGood ? `The keeper's last good run was ${esc(when(i.lastGood))}.` : 'No keeper run has been recorded.'} ${keeperNote} App tokens last about 24 hours, so their syncs will start failing if this goes on.`,
        steps: ['Press <b>Run token keeper</b>.', 'If it fails, press <b>View run on GitHub</b> and read the red step.'],
        actions: ['keeper', 'run'] };
    case 'keeper-reconnect': {
      const why = { 'refresh-rejected': 'GHL refused the app\'s refresh token (the app may have been uninstalled or re-authorised elsewhere).', 'save-failed': 'GHL gave a new refresh token, but saving it to GitHub failed, so the saved one no longer works.', 'missing-secrets': 'The app\'s GitHub secrets (GHL_APP_CLIENT_ID, GHL_APP_CLIENT_SECRET, GHL_APP_REFRESH_TOKEN) are missing.' }[i.detail] || 'The app connection needs to be renewed.';
      return {
        title: 'Re-connect the LeadPro Connector app',
        what: `${why} App tokens already minted keep working for up to 24 hours; after that, syncs for app firms stop.`,
        steps: ['In the GHL developer portal, open <b>LFMP LeadPro Connector → Auth → Install link</b>, open it in the LFMP Chrome profile, choose the agency and <b>All sub-accounts</b>, and allow.', 'In a plain Terminal: run the connect script with the GitHub option (see the builder\'s HANDOFF.md, "Re-connect"), paste the one-time code.', 'Press <b>Run token keeper</b>. This clears when it succeeds.'],
        actions: ['keeper', 'run'] };
    }
    case 'keeper-failed':
      if (i.detail === 'no-secrets-token') return {
        title: 'Token keeper can\'t save to GitHub',
        what: 'The agency token needs refreshing, but the keeper\'s GitHub token (<span class="mono">KEEPER_GH_TOKEN</span>) is missing, expired, revoked or lacks the Secrets permission. The keeper did <b>not</b> refresh, so nothing is lost yet. The agency token stops working when it expires (within 6 hours of this alert first showing).',
        steps: ['On GitHub: Settings → Developer settings → Fine-grained tokens → regenerate (or create) the <b>LeadPro token keeper</b> token: only <span class="mono">leadpro-kpi</span>, Secrets = Read and write.', 'In a plain Terminal: <span class="mono">gh secret set KEEPER_GH_TOKEN -R peejayedz/leadpro-kpi</span> and paste it.', 'Press <b>Run token keeper</b>. This clears when it succeeds.'],
        actions: ['keeper', 'run'] };
      return {
        title: 'Token keeper failed',
        what: `The last token keeper run stopped${i.category === 'ghl' ? ' because GHL kept failing or couldn\'t be reached' : i.category === 'github' ? ' while saving to GitHub' : ' with an unexpected error'}. ${keeperNote} Tokens minted earlier keep working for up to 24 hours.`,
        steps: ['Usually temporary: the next hourly run clears it.', 'If it lasts more than 2 hours, press <b>Run token keeper</b> and then <b>View run on GitHub</b>.'],
        actions: ['keeper', 'run'] };
    case 'unmapped':
      return ctx.care === false ? {
        title: driftText(i) || 'Mapping out of date',
        what: 'GHL has stages or pipelines this firm\'s mapping doesn\'t know about: a stage was added or renamed, a stage in the mapping no longer exists, or a counted pipeline disappeared. This firm\'s numbers are counted exactly as before; check the mapping still says what you mean.',
        steps: ['Press <b>Edit mapping</b>, then <b>Re-read GHL</b>, check each step and save. This clears on the next sync once the mapping matches GHL.'],
        actions: ['map', 'firm'] } : {
        title: driftText(i) || 'Pipelines not mapped',
        what: `GHL has ${i.stages ? `<b>${i.stages}</b> stage${i.stages === 1 ? '' : 's'} this firm's mapping doesn't cover (new or renamed)` : 'pipeline changes the mapping doesn\'t cover'}${i.pipelinesNew ? `, <b>${i.pipelinesNew}</b> new pipeline${i.pipelinesNew === 1 ? '' : 's'}` : ''}${i.pipelinesGone ? `, and <b>${i.pipelinesGone}</b> counted pipeline${i.pipelinesGone === 1 ? '' : 's'} no longer there` : ''}. People in an unmapped stage <b>count nowhere</b> until it's mapped.`,
        steps: ['Press <b>Map pipelines</b>, then <b>Re-read GHL</b>. New stages and pipelines are marked; pick a bucket for each (or Ignore) and save.', 'This clears on the next sync once every stage is mapped.'],
        actions: ['map', 'firm'] };
    case 'mapping-review':
      return {
        title: 'Review mapping',
        what: `This firm was set up automatically from the Sub-account Builder, and its pipeline stages were <b>guessed</b> because ${i.detail === 'unknown-snapshot' ? 'its GHL snapshot has no mapping preset yet' : 'some stages from the snapshot\'s preset weren\'t found in its GHL pipeline (renamed or removed)'}. The dashboard works, but its funnel may count the wrong stages.`,
        steps: ['Press <b>Edit mapping</b>, check each funnel step against the firm\'s pipeline, and save. This clears when the mapping is saved.', 'If many firms use the same snapshot, ask for a preset in <span class="mono">firms/_presets/</span> so the next ones are mapped for you.'],
        actions: ['map', 'firm'] };
    case 'app-missing':
      return {
        title: 'App not installed on this sub-account',
        what: `This firm uses the app token, but the <b>LFMP LeadPro Connector</b> app isn't installed on ${sub}, so no token can be made. Its last token keeps working for up to 24 hours.`,
        steps: ['In GHL (agency view) → Marketplace → <b>LFMP LeadPro Connector</b> → make sure it\'s installed on this sub-account (or on all sub-accounts).', 'Press <b>Run token keeper</b>, then <b>Re-sync</b>.'],
        actions: ['keeper', 'resync', 'run', 'firm'] };
    case 'app-token':
      return {
        title: 'Couldn\'t refresh this firm\'s app token',
        what: `The token keeper couldn't ${i.detail === 'save-failed' ? `save a new token into ${key}` : 'get a new token from GHL'} for this firm. Its last token keeps working for up to 24 hours${i.lastGood ? ` (made ${esc(when(i.lastGood))})` : ''}.`,
        steps: ['Press <b>Run token keeper</b>.', 'If it fails again, press <b>View run on GitHub</b> and read the red step.'],
        actions: ['keeper', 'run', 'firm'] };
    // v1.37.0 LeadPro Reports: the firm's last BrightLocal build failed (status/reports-status.json). The KPI numbers are
    // not affected; the client's Reports page keeps its last numbers.
    case 'reports': {
      const why = { auth: 'BrightLocal refused the key', no_report: 'BrightLocal has no Rank Tracker report for the picked location', config: 'Reports isn\'t fully set up (location or passphrase missing)', network: 'BrightLocal didn\'t answer', server: 'BrightLocal had an error', crashed: 'the job stopped before it finished' }[i.category] || 'the build stopped';
      return {
        title: 'Reports build failed',
        what: `The last LeadPro Reports build for this firm failed: ${esc(why)}${i.detail ? ` (${esc(i.detail)})` : ''}. The KPI dashboard isn't affected; the Reports page keeps its last numbers.`,
        steps: ['Press <b>View run on GitHub</b> to see the red step.', i.category === 'auth' ? 'Check the BrightLocal key: the repo secrets <span class="mono">BRIGHTLOCAL_API_KEY</span> (and <span class="mono">BRIGHTLOCAL_API_SECRET</span> if BrightLocal gave one).' : 'In the Builder: the client\'s <b>Reports</b> tab → <b>Build now</b>. This clears as soon as a build succeeds.'],
        actions: ['run', 'firm'] };
    }
    default:
      return { title: 'Unknown issue', what: '', steps: [], actions: [] };
  }
}
export function fmtMinutes(now, iso) {
  const m = Math.max(0, Math.round(((now ?? Date.now()) - Date.parse(iso)) / 60e3));
  return m < 120 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} hours` : `${Math.round(m / 1440)} days`;
}
