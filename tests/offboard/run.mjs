// Offboard tests (v1.47.0, Builder queue item 22).   Run:  node tests/offboard/run.mjs   (Node 20+, no dependencies)
//
// scripts/offboard.mjs on a temp copy of a firm: every kind keeps the data (KPI history, reports.json), is safe to run
// twice, and Restore undoes exactly what Offboard did (a firm whose GHL link was removed comes back as a Draft).
// removeLinks with a fake menu module (no GHL). plan-matrix and the Reports build skip offboarded firms.
// Writes nothing in the repo.
import { readFile, writeFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planOffboard, applyKind, removeLinks, KINDS, statusFile } from '../../scripts/offboard.mjs';
import { pullable, configPath } from '../../scripts/reports-core.mjs';

const run = promisify(execFile);
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`); };
const ok = (v, m) => { if (!v) throw new Error(m); };
const J = async p => JSON.parse(await readFile(p, 'utf8'));
const W = (p, o) => writeFile(p, `${JSON.stringify(o, null, 2)}\n`);

const LOC = 'AbCdEfGhIjKlMnOpQrSt';
async function firm({ reports = true, menu = true } = {}) {
  const root = `${await mkdtemp(join(tmpdir(), 'offb-'))}/`;
  await mkdir(`${root}firms/zz-test/data`, { recursive: true });
  await W(`${root}firms/index.json`, [{ slug: 'other', secretKey: 'OTHER', name: 'Other' }, { slug: 'zz-test', secretKey: 'ZZ_TEST', name: 'ZZ Test', locationId: LOC, ...(menu ? { status: 'ready' } : {}) }]);
  await W(`${root}firms/zz-test/config.json`, { locationId: LOC, ...(menu ? { menuLink: { id: 'm1' } } : {}) });
  await W(`${root}firms/zz-test/data/kpis.json`, { generatedAt: 'x', leads: 42 });
  if (reports) await W(`${root}${configPath('zz-test')}`, { enabled: true, status: 'live', menuLink: { id: 'r1' }, sources: {} });
  return root;
}

test('plan: checks slug, kind and that the firm has what the kind needs', async () => {
  const root = await firm({ reports: false });
  eq((await planOffboard({ root, slug: 'Bad Slug', kind: 'offboard-kpi' })).error, 'No valid firm slug.', 'bad slug');
  ok((await planOffboard({ root, slug: 'zz-test', kind: 'delete' })).error, 'unknown kind refused');
  ok(/no Reports/.test((await planOffboard({ root, slug: 'zz-test', kind: 'offboard-reports' })).error), 'no reports');
  eq(await planOffboard({ root, slug: 'zz-test', kind: 'offboard-links' }), { key: 'ZZ_TEST', location: LOC }, 'links plan');
  ok(!KINDS.some(k => /delete/.test(k)), 'there is no delete kind');
  await rm(root, { recursive: true });
});

test('offboard-kpi then restore-kpi: flags only, history kept, twice is safe, other firms untouched', async () => {
  const root = await firm();
  const r1 = await applyKind({ root, slug: 'zz-test', kind: 'offboard-kpi', at: 'T1' });
  eq(r1.changed, ['firms/index.json', 'firms/zz-test/data/kpis.json'], 'changed files');
  const idx = await J(`${root}firms/index.json`), k = await J(`${root}firms/zz-test/data/kpis.json`);
  eq(idx[1].offboarded, 'T1', 'index flag'); eq(k.leads, 42, 'numbers kept'); eq(k.offboarded, true, 'page flag');
  eq(idx[0], { slug: 'other', secretKey: 'OTHER', name: 'Other' }, 'other firm untouched');
  eq((await applyKind({ root, slug: 'zz-test', kind: 'offboard-kpi', at: 'T2' })).changed, [], 'second run changes nothing');
  await applyKind({ root, slug: 'zz-test', kind: 'restore-kpi' });
  eq((await J(`${root}firms/index.json`))[1], { slug: 'zz-test', secretKey: 'ZZ_TEST', name: 'ZZ Test', locationId: LOC, status: 'ready' }, 'index back as it was');
  eq(await J(`${root}firms/zz-test/data/kpis.json`), { generatedAt: 'x', leads: 42 }, 'kpis back as it was');
  await rm(root, { recursive: true });
});

test('offboard-reports then restore-reports: no builds while offboarded, back to its status', async () => {
  const root = await firm();
  await applyKind({ root, slug: 'zz-test', kind: 'offboard-reports', at: 'T1' });
  const c = await J(`${root}${configPath('zz-test')}`);
  eq(c.offboarded, { at: 'T1', prevStatus: 'live' }, 'flag'); ok(!pullable({ ...c, sources: { ga4: { id: 'x' } } }), 'not pulled');
  await applyKind({ root, slug: 'zz-test', kind: 'restore-reports' });
  const back = await J(`${root}${configPath('zz-test')}`);
  ok(!('offboarded' in back) && back.status === 'live' && back.menuLink?.id === 'r1', 'back as it was');
  await rm(root, { recursive: true });
});

test('links removed while offboarded → Restore brings KPI and Reports back as a Draft without the old menu link', async () => {
  const root = await firm();
  await applyKind({ root, slug: 'zz-test', kind: 'offboard-kpi', at: 'T1' });
  await applyKind({ root, slug: 'zz-test', kind: 'offboard-reports', at: 'T1' });
  await applyKind({ root, slug: 'zz-test', kind: 'offboard-links', at: 'T1', links: { kpi: 'removed', reports: 'removed' } });
  eq((await J(`${root}firms/index.json`))[1].offboardLinkRemoved, true, 'remembered');
  eq((await J(`${root}${configPath('zz-test')}`)).offboarded.linkRemoved, true, 'remembered (reports)');
  await applyKind({ root, slug: 'zz-test', kind: 'restore-kpi' });
  await applyKind({ root, slug: 'zz-test', kind: 'restore-reports' });
  const i = (await J(`${root}firms/index.json`))[1], c = await J(`${root}firms/zz-test/config.json`), rp = await J(`${root}${configPath('zz-test')}`);
  ok(!i.offboarded && !i.offboardLinkRemoved, 'flags gone'); eq(i.status, 'ready', 'an existing status is kept');
  ok(!c.menuLink, 'old KPI menu link id dropped'); eq(rp.status, 'draft', 'reports = draft'); ok(!rp.menuLink, 'old reports link id dropped');
  await rm(root, { recursive: true });
});

test('removeLinks: only this firm, a failure is reported, nothing else called', async () => {
  const calls = [];
  const menu = { removeMenuLink: async a => { calls.push(['kpi', a.slug, a.locationId]); return 'removed'; }, removeReportsLink: async a => { calls.push(['rp', a.slug]); return 'changed-by-hand'; } };
  const r = await removeLinks({ token: 't', locationId: LOC, slug: 'zz-test', hasKpi: true, hasReports: true, menu });
  eq(r.links, { kpi: 'removed', reports: 'changed-by-hand' }, 'results'); ok(/"Reports" link not removed/.test(r.error), 'error says which');
  eq(calls, [['kpi', 'zz-test', LOC], ['rp', 'zz-test']], 'calls');
  const none = await removeLinks({ token: 't', locationId: LOC, slug: 'zz-test', hasKpi: false, hasReports: false, menu });
  eq(none, { links: { kpi: 'none', reports: 'none' }, error: '' }, 'nothing to remove');
  eq(statusFile('zz-test'), 'status/offboard-zz-test.json', 'status file');
});

test('plan-matrix skips an offboarded firm', async () => {
  const idx = await J(join(ROOT, 'firms/index.json'));
  const f = idx.find(x => !x.reportsOnly && x.status !== 'needsMapping');
  ok(f, 'a live firm in the index');
  const src = await readFile(join(ROOT, 'scripts/plan-matrix.mjs'), 'utf8');
  ok(/if \(f\.offboarded\) \{ console\.log\(`\$\{f\.slug\}: offboarded, not synced\.`\); continue; \}/.test(src), 'plan-matrix has the offboarded skip');
  const { stdout } = await run(process.execPath, [join(ROOT, 'scripts/plan-matrix.mjs')], { env: { ...process.env, GITHUB_OUTPUT: '' } }).catch(e => e);
  ok(!/offboarded, not synced/.test(stdout || ''), 'no firm is offboarded in the real list');
});

test('Scorecards: an offboarded firm never needs attention (counts, greeting)', async () => {
  const GC = await import('../../admin/greet-count.mjs');
  const issues = [{ slug: 'zz-gone', kind: 'stale', firstSeen: new Date(0).toISOString() }, { slug: 'acme', kind: 'stale', firstSeen: new Date(0).toISOString() }];
  const firms = [{ slug: 'acme', name: 'Acme' }, { slug: 'zz-gone', name: 'Gone', offboarded: '2026-12-15T00:00:00Z' }];
  ok(!GC.needsAttention(firms[1], {}, issues), 'offboarded: no attention');
  eq(GC.attentionCount(firms, { showTests: true, issues }), GC.needsAttention(firms[0], {}, issues) ? 1 : 0, 'only the live firm can count');
});

let pass = 0, fail = 0;
for (const t of tests) {
  try { await t.fn(); pass++; console.log(`✔ ${t.name}`); } catch (e) { fail++; console.log(`✖ ${t.name}\n  ${e.message}`); }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
