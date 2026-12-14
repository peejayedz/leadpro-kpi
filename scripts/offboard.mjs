// v1.47.0 (Builder queue item 22): Offboard a client, KEEPING its data. Started only by the Builder's Offboard / Restore
// (PJ only, after a confirm with the client's name typed), through menu-link.yml with one of these kinds:
//   offboard-kpi       firms/index.json entry gets "offboarded" (the sync skips it; KPI history stays) and data/kpis.json
//                      gets "offboarded": true, so the dashboard shows "This page is no longer available". Nothing deleted.
//   offboard-reports   reports-config.json gets "offboarded" { at, prevStatus } (no more nightly builds; reports.json stays);
//                      the report page shows "This page is no longer available".
//   offboard-links     removes exactly this firm's own "KPI Dashboard" and "Reports" links from its GHL menu (removeMenuLink /
//                      removeReportsLink, the same guarded reversals Remove uses). Nothing else in GHL is touched.
//   restore-kpi        takes "offboarded" off again. If its menu link was removed while offboarded, the firm comes back as a
//                      Draft (the Builder's "Add to GHL menu" puts the link back after a confirm); otherwise as it was.
//   restore-reports    the same for Reports.
// Every kind is safe to run twice. Usage: node scripts/offboard.mjs plan | run   (env NF_SLUG, NF_KIND, NF_REQUEST;
// run with offboard-links needs GHL_MENU_TOKEN + NF_LOCATION). Never prints a token or a passphrase.
import { readFile, writeFile, mkdir, appendFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { configPath, reportsOnlyValue } from './reports-core.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const env = process.env, log = m => console.log(m);
const jsonText = o => `${JSON.stringify(o, null, 2)}\n`;
const readJSON = async (p, f = null) => { try { return JSON.parse(await readFile(p, 'utf8')); } catch { return f; } };
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const output = async o => { if (env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, Object.entries(o).map(([k, v]) => `${k}=${v}`).join('\n') + '\n'); };
export const KINDS = ['offboard-kpi', 'offboard-reports', 'offboard-links', 'restore-kpi', 'restore-reports'];
export const statusFile = slug => `status/offboard-${slug}.json`;
const kpisPath = slug => `firms/${slug}/data/kpis.json`;

// Which firm, and does this kind make sense for it? Returns { key, location } or { error }.
export async function planOffboard({ root = ROOT, slug, kind }) {
  if (!SLUG_RE.test(slug || '')) return { error: 'No valid firm slug.' };
  if (!KINDS.includes(kind)) return { error: `Unknown kind "${kind}".` };
  const index = await readJSON(`${root}firms/index.json`, []), rp = await readJSON(`${root}${configPath(slug)}`);
  const ro = reportsOnlyValue(rp?.reportsOnly), row = index.find(f => f.slug === slug) || (ro ? { slug, secretKey: ro.secretKey, locationId: ro.locationId, reportsOnly: true } : null);
  if (!row) return { error: `"${slug}" isn't in the firm list.` };
  if (/kpi$/.test(kind) && row.reportsOnly) return { error: `${slug} has no KPI dashboard.` };
  if (/reports$/.test(kind) && !rp?.enabled) return { error: `${slug} has no Reports set up.` };
  const kpi = await readJSON(`${root}firms/${slug}/config.json`);
  const location = kpi?.locationId || row.locationId || '';
  if (kind === 'offboard-links' && !/^[A-Za-z0-9]{15,30}$/.test(location)) return { error: `${slug} has no GHL location id.` };
  return { key: row.secretKey || slug.toUpperCase().replace(/-/g, '_'), location };
}

// The file changes for one kind (pure apart from reading/writing under root). Returns { changed: [paths], detail }.
export async function applyKind({ root = ROOT, slug, kind, at = new Date().toISOString(), links = null }) {
  const changed = [], write = async (p, o) => { await writeFile(`${root}${p}`, jsonText(o)); changed.push(p); };
  const index = await readJSON(`${root}firms/index.json`, []), i = index.findIndex(f => f.slug === slug);
  const rpPath = configPath(slug), rp = await readJSON(`${root}${rpPath}`);
  if (kind === 'offboard-kpi') {
    if (i < 0) throw new Error(`${slug} isn't in firms/index.json.`);
    if (!index[i].offboarded) { index[i] = { ...index[i], offboarded: at }; await write('firms/index.json', index); }
    const k = await readJSON(`${root}${kpisPath(slug)}`);
    if (k && k.offboarded !== true) await write(kpisPath(slug), { ...k, offboarded: true });
    return { changed, detail: 'KPI sync stopped; history kept' };
  }
  if (kind === 'restore-kpi') {
    if (i < 0) throw new Error(`${slug} isn't in firms/index.json.`);
    const { offboarded, offboardLinkRemoved, ...rest } = index[i];
    if (offboarded || offboardLinkRemoved) {
      // its "KPI Dashboard" link was taken out while offboarded → back as a Draft (Add to GHL menu puts it back)
      index[i] = offboardLinkRemoved && !rest.status ? { ...rest, status: 'draft' } : rest; await write('firms/index.json', index);
      if (offboardLinkRemoved) { const c = await readJSON(`${root}firms/${slug}/config.json`); if (c?.menuLink) { delete c.menuLink; await write(`firms/${slug}/config.json`, c); } }
    }
    const k = await readJSON(`${root}${kpisPath(slug)}`);
    if (k && 'offboarded' in k) { const { offboarded: _o, ...kk } = k; await write(kpisPath(slug), offboardLinkRemoved ? { ...kk, status: 'draft' } : kk); }
    return { changed, detail: offboardLinkRemoved ? 'KPI sync back on, as a Draft (add its GHL menu link again)' : 'KPI sync back on' };
  }
  if (kind === 'offboard-reports') {
    if (!rp?.enabled) throw new Error(`${slug} has no Reports set up.`);
    if (!rp.offboarded) await write(rpPath, { ...rp, offboarded: { at, prevStatus: rp.status || 'draft' } });
    return { changed, detail: 'Reports stopped; numbers kept' };
  }
  if (kind === 'restore-reports') {
    if (!rp?.offboarded) return { changed, detail: 'Reports were not stopped' };
    const { offboarded, ...rest } = rp;
    const linkGone = !!offboarded.linkRemoved;
    const next = linkGone ? { ...rest, status: 'draft' } : { ...rest, status: offboarded.prevStatus || rest.status };
    if (linkGone) delete next.menuLink;
    await write(rpPath, next);
    return { changed, detail: linkGone ? 'Reports back on, as a Draft (add its GHL menu link again)' : 'Reports back on' };
  }
  if (kind === 'offboard-links') {
    // links = { kpi: 'removed'|'none'|…, reports: … } from the GHL step; remember which ones went so Restore knows
    if (i >= 0 && links?.kpi === 'removed' && !index[i].offboardLinkRemoved) { index[i] = { ...index[i], offboardLinkRemoved: true }; await write('firms/index.json', index); }
    if (rp?.enabled && links?.reports === 'removed') {
      const off = rp.offboarded || { at, prevStatus: rp.status || 'draft' };
      if (!off.linkRemoved) await write(rpPath, { ...rp, offboarded: { ...off, linkRemoved: true } });
    }
    return { changed, detail: `KPI link ${links?.kpi || 'none'} · Reports link ${links?.reports || 'none'}` };
  }
  throw new Error(`Unknown kind "${kind}".`);
}

// offboard-links: remove both of the firm's own links (only those that exist and are exactly ours). A failure stops here.
export async function removeLinks({ token, locationId, slug, hasKpi, hasReports, menu }) {
  const out = { kpi: 'none', reports: 'none' };
  if (hasKpi) out.kpi = await menu.removeMenuLink({ token, locationId, slug });
  if (hasReports) out.reports = await menu.removeReportsLink({ token, locationId, slug });
  const bad = Object.entries(out).find(([, v]) => !['removed', 'none'].includes(v));
  return { links: out, error: bad ? `${bad[0] === 'kpi' ? '"KPI Dashboard"' : '"Reports"'} link not removed (${bad[1]})` : '' };
}

async function cmdPlan() {
  const slug = (env.NF_SLUG || '').trim(), kind = env.NF_KIND;
  const p = await planOffboard({ slug, kind });
  if (p.error) { log(`Refused: ${p.error}`); return 1; }
  log(`${slug}: ${kind}.`);
  await output({ key: p.key, location: p.location });
  return 0;
}
async function cmdRun() {
  const slug = (env.NF_SLUG || '').trim(), kind = env.NF_KIND, at = new Date().toISOString();
  const p = await planOffboard({ slug, kind });
  if (p.error) { log(`Refused: ${p.error}`); return 1; }
  let links = null, error = '';
  if (kind === 'offboard-links') {
    const menu = await import('./ghl-menu.mjs');
    const index = await readJSON(`${ROOT}firms/index.json`, []), row = index.find(f => f.slug === slug), rp = await readJSON(`${ROOT}${configPath(slug)}`);
    const r = await removeLinks({ token: env.GHL_MENU_TOKEN, locationId: env.NF_LOCATION || p.location, slug, hasKpi: !!row, hasReports: !!rp?.enabled, menu });
    links = r.links; error = r.error;
  }
  const res = error ? { changed: [], detail: '' } : await applyKind({ slug, kind, at, links });
  await mkdir(`${ROOT}status`, { recursive: true });
  const prev = await readJSON(`${ROOT}${statusFile(slug)}`, {});
  await writeFile(`${ROOT}${statusFile(slug)}`, jsonText({ ...prev, slug, [kind]: { request: String(env.NF_REQUEST || '').slice(0, 60), at, result: error ? 'failed' : 'ok', ...(links ? { links } : {}), ...(error ? { reason: error } : { detail: res.detail }) } }));
  log(error ? `${slug}: ${kind} failed: ${error}. Nothing else was changed.` : `${slug}: ${kind} done (${res.detail}).`);
  return error ? 1 : 0;
}

const CMDS = { plan: cmdPlan, run: cmdRun };
const isMain = () => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } };
if (process.argv[1] && isMain()) {
  const fn = CMDS[process.argv[2]];
  if (!fn) { console.error(`Usage: node scripts/offboard.mjs ${Object.keys(CMDS).join('|')}`); process.exit(1); }
  fn().then(c => { process.exitCode = c; }, e => { console.error(`offboard ${process.argv[2]}: ${e.message}`); process.exitCode = 1; });
}
