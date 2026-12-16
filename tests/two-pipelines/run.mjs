// Hedayati Law Group (queue item 24, 15 Dec 2026): a firm moving onto the LFMP template counts BOTH pipelines for ~30 days
// (the old "Marketing Pipeline" for history + the template's "Lead Stages" for new leads).
//   Run:  node tests/two-pipelines/run.mjs   (Node 20+, no dependencies)
//
// Real scripts/sync.mjs against tests/care/mock-ghl.mjs, in a temp copy of the repo, with Hedayati's config.json and
// discovery.json as they were on 15 Dec 2026, saved in this folder (the live firm moved on: its old pipeline is gone):
//   1. With only old-pipeline leads (the state before the switch-over), the new config gives EXACTLY the same numbers as the
//      old one (Marketing Pipeline only), in every period.
//   2. Leads in Lead Stages are counted on top, with the template's funnel steps; the old config ignores them.
//   3. A lead moved by hand (Phone Lead → Stage 2: Phone lead) is still one lead, not two.
//   4. A third, uncounted pipeline never counts; no "stage not mapped" drift; config.json isn't rewritten by the sync.
// Writes nothing in the repo.

import { readFile, writeFile, mkdtemp, mkdir, cp, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock } from '../care/mock-ghl.mjs';

const run = promisify(execFile);
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (v, what) => { if (!v) throw new Error(what); };
const readJSON = async p => JSON.parse(await readFile(p, 'utf8'));
const jsonText = o => JSON.stringify(o, null, 2) + '\n';

const NEW = await readJSON(join(ROOT, 'tests/two-pipelines/hedayati-2026-12-15.config.json'));
const DISC = await readJSON(join(ROOT, 'tests/two-pipelines/hedayati-2026-12-15.discovery.json'));
const OLD_P = DISC.pipelines.find(p => p.name === 'Marketing Pipeline');
const LEAD_P = DISC.pipelines.find(p => p.name === 'Lead Stages');
const OTHER = { id: 'otherPipe0000000001', name: 'Onboarding', stages: [{ id: 'ob-1', name: 'Kick-off' }] };
const PIPES = [OLD_P, LEAD_P, OTHER];
// The config as it was before item 24: Marketing Pipeline only, old stage names, no turned-away stages.
const isTemplateStage = s => LEAD_P.stages.some(x => x.name === s);
const OLD = {
  ...NEW,
  pipelines: ['Marketing Pipeline'],
  pipelineIds: [{ id: OLD_P.id, name: 'Marketing Pipeline' }],
  stages: Object.fromEntries(Object.entries(NEW.stages).map(([k, v]) => [k, v.filter(s => !isTemplateStage(s))])),
  turnedAway: { ...NEW.turnedAway, stages: [], reasonLabels: {} },
};

const DAY = 864e5;
let n = 0;
const mk = (p, s, daysAgo, status = 'open') => { n++; const at = new Date(Date.now() - daysAgo * DAY).toISOString(); return { id: `o${n}`, contactId: `c${n}`, pipelineId: p.id, pipelineStageId: s.id, status, monetaryValue: 100, createdAt: at, updatedAt: at, lastStageChangeAt: at, source: 'Web form', name: `Opp ${n}` }; };
// old pipeline: 3 leads per stage, spread over the last ~120 days
const OLD_OPPS = OLD_P.stages.flatMap((s, i) => [mk(OLD_P, s, 2 + i * 3), mk(OLD_P, s, 25 + i * 5), mk(OLD_P, s, 70 + i * 7)]);
// template pipeline: 2 leads per stage, last 20 days
const NEW_OPPS = LEAD_P.stages.flatMap((s, i) => [mk(LEAD_P, s, 1 + i), mk(LEAD_P, s, 8 + i)]);
const OTHER_OPPS = [mk(OTHER, OTHER.stages[0], 3), mk(OTHER, OTHER.stages[0], 12)];

async function repo(cfg) {
  const dir = await mkdtemp(join(tmpdir(), 'lpk-two-'));
  await cp(join(ROOT, 'scripts'), join(dir, 'scripts'), { recursive: true });
  await cp(join(ROOT, 'firms/_defaults.json'), join(dir, 'firms/_defaults.json'));
  await cp(join(ROOT, 'firms/_defaults'), join(dir, 'firms/_defaults'), { recursive: true });
  await mkdir(join(dir, 'firms/fx'), { recursive: true });
  await writeFile(join(dir, 'firms/fx/config.json'), jsonText({ ...cfg, locationId: 'MOCKLOCATION0001' }));
  await writeFile(join(dir, 'firms/fx/discovery.json'), jsonText({ ...DISC, pipelines: PIPES }));
  await writeFile(join(dir, 'firms/index.json'), jsonText([{ slug: 'fx', secretKey: 'FX', name: 'Fx Law', locationId: 'MOCKLOCATION0001' }]));
  return dir;
}
async function sync(cfg, opps) {
  const dir = await repo(cfg), mock = await startMock({ pipelines: PIPES, opps });
  try {
    const resultFile = join(dir, 'result.json');
    let code = 0, out = '';
    try { const r = await run(process.execPath, [join(dir, 'scripts/sync.mjs'), 'fx'], { env: { PATH: process.env.PATH, GHL_API_BASE: mock.url, GHL_TOKEN: 'mock', DASHBOARD_PASSPHRASE: '', GHL_BACKOFF_MS: '5', SYNC_RESULT_FILE: resultFile }, maxBuffer: 64e6 }); out = r.stdout + r.stderr; }
    catch (e) { code = e.code || 1; out = (e.stdout || '') + (e.stderr || ''); }
    return { code, out, result: await readJSON(resultFile).catch(() => null), kpis: await readJSON(join(dir, 'firms/fx/data/kpis.json')).catch(() => null), cfg: await readJSON(join(dir, 'firms/fx/config.json')) };
  } finally { await mock.close(); await rm(dir, { recursive: true, force: true }); }
}
const numbers = k => { const x = JSON.parse(JSON.stringify(k)); delete x.generatedAt; delete x.sync; if (x.notice) delete x.notice.graduatedAt;   // run times, not numbers
  for (const p of Object.values(x.periods || {})) { delete p.from; delete p.to; } return x; };
const c90 = k => k.periods.last90.current;
// Paths whose values differ (short error messages instead of two whole kpis.json files)
const diff = (a, b, path = '') => {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (a && b && typeof a === 'object' && typeof b === 'object') return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(k => diff(a[k], b[k], path + '.' + k));
  return [`${path}: ${JSON.stringify(b)} → ${JSON.stringify(a)}`];
};
const same = (a, b, what) => { const d = diff(a, b); if (d.length) throw new Error(`${what}: ${d.length} difference(s): ${d.slice(0, 12).join(' · ')}`); };

test('Config: both pipelines by id, every template stage name exists in Lead Stages, old names exist in Marketing Pipeline', () => {
  eq(NEW.pipelineIds.map(r => r.id), [OLD_P.id, LEAD_P.id], 'pipelineIds'); eq(NEW.pipelines, ['Marketing Pipeline', 'Lead Stages'], 'names');
  const all = new Set([...OLD_P.stages, ...LEAD_P.stages].map(s => s.name));
  for (const s of [...Object.values(NEW.stages).flat(), ...NEW.turnedAway.stages]) ok(all.has(s), `stage "${s}" not in discovery.json`);
  eq(NEW.stages.consultHeld.includes('Stage 9: Consultation Showed - Lead Thinking') && NEW.stages.consultHeld.includes('Visit Attended'), true, 'Visit Attended ≈ Stage 9 (PJ 24.6): same funnel step');
});

test('Before the switch-over (old-pipeline leads only): new config = old config, every period, every number', async () => {
  const a = await sync(OLD, OLD_OPPS), b = await sync(NEW, OLD_OPPS);
  eq([a.code, b.code], [0, 0], 'both synced'); ok(c90(a.kpis).totalLeads > 0, 'old config counts leads');
  same(numbers(b.kpis), numbers(a.kpis), 'kpis.json numbers identical');
});

test('After the switch-over: Lead Stages leads counted on top, with the template funnel; old config ignores them', async () => {
  const a = await sync(OLD, [...OLD_OPPS, ...NEW_OPPS]), b = await sync(NEW, [...OLD_OPPS, ...NEW_OPPS]), only = await sync(NEW, NEW_OPPS);
  eq(b.code, 0, 'synced');
  eq(c90(b.kpis).totalLeads, c90(a.kpis).totalLeads + c90(only.kpis).totalLeads, 'new = old + Lead Stages');
  eq(c90(only.kpis).totalLeads, NEW_OPPS.length, 'every Lead Stages lead counted');
  eq(c90(only.kpis).signed, 2, 'Stage 11 = signed'); eq(c90(only.kpis).noShows, 2, 'Stage 10 = no-show');
  ok(c90(only.kpis).turnedAway >= 6, 'Stages 7, 8, 12 = turned away');
  eq(c90(a.kpis).totalLeads, (await sync(OLD, OLD_OPPS)).kpis.periods.last90.current.totalLeads, 'old config: Lead Stages ignored');
});

test('A lead moved by hand (Phone Lead → Stage 2: Phone lead) is still one lead', async () => {
  const phone = OLD_P.stages.find(s => s.name === 'Phone Lead'), st2 = LEAD_P.stages.find(s => s.name === 'Stage 2: Phone lead');
  const before = mk(OLD_P, phone, 1), after = { ...before, pipelineId: LEAD_P.id, pipelineStageId: st2.id };
  const a = await sync(NEW, [before]), b = await sync(NEW, [after]);
  eq([c90(a.kpis).totalLeads, c90(b.kpis).totalLeads], [1, 1], 'one lead before and after the move');
});

test('Uncounted pipeline never counts; no drift; the sync leaves config.json as it is', async () => {
  const a = await sync(NEW, [...OLD_OPPS, ...NEW_OPPS]), b = await sync(NEW, [...OLD_OPPS, ...NEW_OPPS, ...OTHER_OPPS]);
  same(numbers(b.kpis), numbers(a.kpis), 'Onboarding pipeline ignored');
  ok(!/not mapped|pipeline gone/.test(b.out), 'no drift warning');
  const strip = c => { const x = { ...c }; delete x.locationId; return x; };
  eq(strip(b.cfg), strip(NEW), 'config.json unchanged by the sync');
});

let failed = 0;
for (const t of tests) {
  try { await t.fn(); console.log(`✓ ${t.name}`); }
  catch (e) { failed++; console.log(`✗ ${t.name}\n    ${e.message}`); }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
