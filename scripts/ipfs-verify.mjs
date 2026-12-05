// npm run ipfs:verify [-- images|metadata] [--gateways https://a/ipfs/,https://b/ipfs/]
//
// Checks every file in the IPFS folders recorded in assets/ipfs.json: each of the 100 pictures and the 101 card
// files is fetched from public gateways, tried in order, and a copy counts only when its sha256 is the one of the
// file here (and recorded at upload). One gateway giving exactly those bytes proves the file is published and right,
// so that is a pass; the check asks on until a second one matches too and reports how many did, but a second is
// never required (busy public gateways answer 429). Any gateway giving DIFFERENT bytes fails the check.
// Also checks every card file points at the images folder. Prints a short report and exits 1 on any problem.
// Gentle on the gateways: two files at a time, and a busy answer (429, 5xx) is retried with a growing pause.
// Only reads. Writes verifiedAt into assets/ipfs.json when a folder passes.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPFS_GATEWAYS, MIN_MATCHING_GATEWAYS, WANT_MATCHING_GATEWAYS } from '../site/src/ipfs-gateways.js';
import { PARTS, REPO, TOTAL, folderFiles, pad, parseArgs, paths, readIpfsJson, sha256, useProxyFromEnv, writeIpfsJson } from './ipfs/lib.mjs';

export const DEFAULT_GATEWAYS = IPFS_GATEWAYS;
const NEED = MIN_MATCHING_GATEWAYS;
const WANT = WANT_MATCHING_GATEWAYS;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// One file from one gateway: its sha256, or why not. Busy gateways (429, 5xx) get a few more tries, each after a
// pause twice as long as the one before (Retry-After is honoured when it is short).
async function fetchHash(url, { tries = 4, timeoutMs = 60_000, backoffMs = 2_000, maxBackoffMs = 30_000 } = {}) {
  let last = '';
  for (let i = 1; i <= tries; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let wait = backoffMs * 2 ** (i - 1);
    try {
      const res = await fetch(url, { signal: ctrl.signal, redirect: 'follow' });
      if (res.ok) return { hash: sha256(Buffer.from(await res.arrayBuffer())) };
      last = `HTTP ${res.status}`;
      if (res.status !== 429 && res.status < 500) return { error: last };
      const after = Number(res.headers.get('retry-after'));
      if (res.status === 429 && after > 0 && after * 1000 <= maxBackoffMs) wait = Math.max(wait, after * 1000);
      await res.body?.cancel().catch(() => {});
    } catch (err) { last = err.name === 'AbortError' ? 'timed out' : err.message; } finally { clearTimeout(timer); }
    if (i < tries) await pause(Math.min(wait, maxBackoffMs));
  }
  return { error: last };
}

// Runs jobs a few at a time, to be kind to public gateways.
async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

// The card files must point at the images folder, card by card.
function linkProblems(p, imagesCid) {
  const problems = [];
  for (let n = 1; n <= TOTAL; n++) {
    const card = JSON.parse(readFileSync(join(p.ipfsMetadata, `${n}.json`), 'utf8'));
    if (card.image !== `ipfs://${imagesCid}/${pad(n)}.png`) problems.push(`${n}.json: image is ${card.image}`);
    const source = readFileSync(join(p.metadata, `${pad(n)}.json`));
    if (!source.equals(readFileSync(join(p.ipfsMetadata, `${n}.json`)))) problems.push(`${n}.json is not the same as assets/metadata/${pad(n)}.json`);
  }
  const coll = JSON.parse(readFileSync(join(p.ipfsMetadata, 'collection.json'), 'utf8'));
  if (!String(coll.image).startsWith(`ipfs://${imagesCid}/`)) problems.push(`collection.json: image is ${coll.image}`);
  return problems;
}

export async function verify({ root = REPO, parts = ['images', 'metadata'], gateways = DEFAULT_GATEWAYS, concurrency = 2, fetchOptions = {}, log = console.log } = {}) {
  const p = paths(root);
  const state = readIpfsJson(p);
  const report = { ok: true, parts: {} };
  for (const part of parts) {
    const rec = state[part];
    if (!rec?.cid || rec.status !== 'uploaded') {
      report.ok = false;
      report.parts[part] = { error: `${part} is not recorded as uploaded in assets/ipfs.json.` };
      log(`${part}: not uploaded yet.`);
      continue;
    }
    const files = folderFiles(PARTS[part].dir(p), PARTS[part].names());
    const problems = [];
    const recorded = new Map((rec.files || []).map((f) => [f.name, f.sha256]));
    for (const f of files) if (recorded.get(f.name) !== f.sha256) problems.push(`${f.name}: the file here is not the one recorded as uploaded`);
    if (part === 'metadata' && state.images?.cid) problems.push(...linkProblems(p, state.images.cid));

    const perGateway = Object.fromEntries(gateways.map((g) => [g, 0]));
    // Gateways in order, one at a time per file, until WANT of them gave the recorded bytes.
    const results = await pool(files, concurrency, async (f) => {
      const good = [];
      const bad = [];
      for (const g of gateways) {
        if (good.length >= WANT) break;
        const r = await fetchHash(`${g}${rec.cid}/${f.name}`, fetchOptions);
        if (r.hash === f.sha256) { good.push(g); perGateway[g]++; } else bad.push(`${new URL(g).host}: ${r.error || 'different bytes'}`);
        // Different bytes from a gateway is never all right, however many others match.
        if (r.hash && r.hash !== f.sha256) problems.push(`${f.name}: ${new URL(g).host} served different bytes (sha256 ${r.hash.slice(0, 12)}...)`);
      }
      if (good.length < NEED) problems.push(`${f.name}: matched on ${good.length} gateways, needs at least ${NEED}. ${bad.join('; ')}`);
      return good.length;
    });
    const passed = results.filter((n) => n >= NEED).length;
    const matchedTwice = results.filter((n) => n >= WANT).length;
    const ok = !problems.length && passed === files.length;
    report.ok &&= ok;
    report.parts[part] = { cid: rec.cid, files: files.length, passed, matchedTwice, matches: Object.fromEntries(files.map((f, i) => [f.name, results[i]])), perGateway, problems };
    log(`${part}: ipfs://${rec.cid}/  ${passed} of ${files.length} files matched sha256 on at least ${NEED} gateway (${matchedTwice} of them on ${WANT}). ${ok ? 'PASS' : 'FAIL'}`);
    for (const [g, n] of Object.entries(perGateway)) log(`  ${g} matched ${n}`);
    for (const pr of problems.slice(0, 20)) log(`  problem: ${pr}`);
    if (problems.length > 20) log(`  ... and ${problems.length - 20} more`);
    if (ok) { state[part] = { ...rec, verifiedAt: new Date().toISOString(), verifiedOn: gateways.filter((g) => perGateway[g]) }; writeIpfsJson(p, state); }
  }
  log(report.ok ? 'IPFS check: PASS' : 'IPFS check: FAIL');
  return report;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  useProxyFromEnv();
  const args = parseArgs();
  const parts = args._.length ? args._ : ['images', 'metadata'];
  for (const part of parts) if (!PARTS[part]) { console.error(`Unknown folder "${part}". Use images or metadata.`); process.exit(1); }
  verify({ root: args.root || REPO, parts, gateways: args.gateways ? String(args.gateways).split(',') : DEFAULT_GATEWAYS })
    .then((r) => process.exit(r.ok ? 0 : 1), (err) => { console.error(`ipfs:verify stopped: ${err.message}`); process.exit(1); });
}
