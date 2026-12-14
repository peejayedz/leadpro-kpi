// v1.49.0 (small fix S2): "Read link id" reads EVERY page of GHL's custom menu links (Hedayati's link was the 11th).
// No network: a fake GHL that serves pages of `size` links (GHL may cap the page size below what we ask for).
import assert from 'node:assert/strict';
import { _listAll } from '../../scripts/ghl-menu.mjs';

const mk = n => Array.from({ length: n }, (_, i) => ({ id: `link-${String(i + 1).padStart(12, '0')}`, title: i === 10 ? 'KPI Dashboard' : `Link ${i + 1}` }));
const fake = (links, size) => { const calls = []; return { calls, page: async skip => { calls.push(skip); return { customMenus: links.slice(skip, skip + size) }; } }; };
let pass = 0; const t = (name, fn) => fn().then(() => { pass++; console.log(`✓ ${name}`); }, e => { console.log(`✗ ${name}\n  ${e.message}`); process.exitCode = 1; });

await t('11 links, GHL caps pages at 10: both pages read, the 11th (KPI Dashboard) is found', async () => {
  const f = fake(mk(11), 10), r = await _listAll('tok', f.page);
  assert.equal(r.customMenus.length, 11); assert.equal(r.customMenus[10].title, 'KPI Dashboard'); assert.deepEqual(f.calls, [0, 10, 11].slice(0, f.calls.length)); assert.ok(f.calls.length >= 2);
});
await t('130 links, pages of 100: read until an empty page', async () => { const f = fake(mk(130), 100); assert.equal((await _listAll('tok', f.page)).customMenus.length, 130); assert.deepEqual(f.calls, [0, 100, 130]); });
await t('one short page: 1 read (no extra call)', async () => { const f = fake(mk(4), 100); assert.equal((await _listAll('tok', f.page)).customMenus.length, 4); assert.deepEqual(f.calls, [0]); });
await t('a server that ignores skip (same page again): stops, no duplicates', async () => { const links = mk(10); let n = 0; const r = await _listAll('tok', async () => { n++; return { customMenus: links }; }); assert.equal(r.customMenus.length, 10); assert.equal(n, 2); });
await t('never more than 50 pages', async () => { let n = 0; await _listAll('tok', async skip => { n++; return { customMenus: mk(10).map(m => ({ ...m, id: `${m.id}-${skip}` })) }; }); assert.equal(n, 50); });
await t('the read is a GET on /custom-menus/ with skip + limit only (the guard allows it)', async () => {
  const { guardMenu } = await import('../../scripts/ghl-menu.mjs');
  assert.doesNotThrow(() => guardMenu('GET', '/custom-menus/?skip=10&limit=100'));
  assert.throws(() => guardMenu('PUT', '/custom-menus/?skip=10'));
});
console.log(`\n${pass} of 6 menu paging tests pass.`);
