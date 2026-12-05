// Tests of the IPFS scripts against a fake Pinata and fake gateways (fake-pinata.mjs). No real upload ever happens:
// every test works on a copy of the card set in a temporary folder and talks only to 127.0.0.1.
// Run with: npm run test:ipfs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { prepare, provenanceOf, retarget } from '../ipfs-prepare.mjs';
import { upload } from '../ipfs-upload.mjs';
import { verify } from '../ipfs-verify.mjs';
import { startFakePinata } from './fake-pinata.mjs';
import { ipfsRecordCheck } from '../lib/cardset.mjs';
import { PLACEHOLDER_CID, writeIpfsFixture, writePreUploadCards } from '../lib/ipfs-fixture.mjs';
import { REPO, TOTAL, folderCid, imageNames, pad, paths, readContents, folderFiles } from './lib.mjs';

const IMG = 'bafybeicsof25lrr2433nnwzqdvdn3wn5mifrhjc3exmejpugmrxkd2ff3e';
const quiet = () => {};
const temps = [];
// A copy of everything the scripts read, so the real assets are never touched. It is always the card set as it was
// before any upload (image lines at ipfs://REPLACE_CID/, the matching fingerprint, no ipfs.json), whatever state the
// real assets/ are in, so these tests pass both before and after the real upload.
function copyRepo() {
  const root = mkdtempSync(join(tmpdir(), 'splatz-ipfs-'));
  temps.push(root);
  for (const d of ['png', 'web']) cpSync(join(REPO, 'assets', d), join(root, 'assets', d), { recursive: true });
  writePreUploadCards({ sourceAssets: join(REPO, 'assets'), assetsDir: join(root, 'assets') });
  return root;
}
after(() => { for (const t of temps) rmSync(t, { recursive: true, force: true }); });
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));

describe('the test copies of the card set', () => {
  // Regression: these tests used to read the real assets/ and broke once the real upload rewrote them.
  test('are the card set before any upload, whether assets/ is before or after the upload', async () => {
    const before = copyRepo();
    const metadata = (root) => readdirSync(join(root, 'assets', 'metadata')).sort().map((f) => readFileSync(join(root, 'assets', 'metadata', f)).toString('base64')).join();
    for (let n = 1; n <= TOTAL; n++) assert.equal(json(join(before, 'assets', 'metadata', `${pad(n)}.json`)).image, `ipfs://${PLACEHOLDER_CID}/${pad(n)}.png`);
    assert.equal(json(join(before, 'assets', 'provenance.json')).provenance, provenanceOf(paths(before)));
    assert.throws(() => readFileSync(paths(before).ipfsJson), /ENOENT/);
    // From a card set that was uploaded (to a made up folder): byte for byte the same "before" copy.
    const dir = mkdtempSync(join(tmpdir(), 'splatz-after-'));
    temps.push(dir);
    const uploaded = await writeIpfsFixture({ sourceAssets: join(REPO, 'assets'), dir: join(dir, 'uploaded'), imagesCid: IMG, metadataCid: 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi', siteUrl: 'https://street-splatz.pages.dev' });
    const again = join(dir, 'again');
    cpSync(join(REPO, 'assets', 'png'), join(again, 'assets', 'png'), { recursive: true });
    writePreUploadCards({ sourceAssets: uploaded.assetsDir, assetsDir: join(again, 'assets') });
    assert.equal(metadata(again), metadata(before));
    assert.equal(json(join(again, 'assets', 'provenance.json')).provenance, json(join(before, 'assets', 'provenance.json')).provenance);
  });
});

describe('ipfs:prepare', () => {
  test('changes only the image line, and proves it', () => {
    const text = readFileSync(join(copyRepo(), 'assets', 'metadata', '007.json'), 'utf8');
    const { text: next, changedLines } = retarget(text, 7, IMG);
    assert.equal(changedLines, 1);
    const a = text.split('\n'); const b = next.split('\n');
    assert.equal(a.length, b.length);
    assert.deepEqual(a.map((l, i) => (l === b[i] ? null : i)).filter((i) => i !== null).map((i) => b[i]), [`  "image": "ipfs://${IMG}/007.png",`]);
    // Running it again on its own output changes nothing.
    assert.equal(retarget(next, 7, IMG).changedLines, 0);
    // A file with no image line, two of them, or the wrong card number is refused.
    assert.throws(() => retarget(text.replace(/\n  "image".*\n/, '\n'), 7, IMG), /exactly one line/);
    assert.throws(() => retarget(text.replace(/(\n  "image".*)\n/, '$1$1\n'), 7, IMG), /exactly one line/);
    assert.throws(() => retarget(text, 8, IMG), /exactly one line/);
  });

  test('writes the card files folder and the new fingerprint, the same bytes every time', () => {
    const root = copyRepo();
    const p = paths(root);
    const original = Object.fromEntries(readdirSync(p.metadata).map((f) => [f, readFileSync(join(p.metadata, f), 'utf8')]));
    const before = json(p.provenance).provenance;
    const r = prepare({ root, imagesCid: IMG, siteUrl: 'https://street-splatz.pages.dev', quiet: true });
    assert.equal(r.rewritten, TOTAL);
    // Byte for byte the same apart from the image line, card by card.
    for (let n = 1; n <= TOTAL; n++) {
      const a = original[`${pad(n)}.json`].split('\n');
      const b = readFileSync(join(p.metadata, `${pad(n)}.json`), 'utf8').split('\n');
      assert.equal(a.length, b.length);
      const diff = a.map((l, i) => (l === b[i] ? null : [l, b[i]])).filter(Boolean);
      assert.equal(diff.length, 1, `card ${n}`);
      assert.match(diff[0][0], /^ {2}"image": "ipfs:\/\/REPLACE_CID\/\d{3}\.png",$/);
      assert.equal(diff[0][1], `  "image": "ipfs://${IMG}/${pad(n)}.png",`);
    }
    // The folder for IPFS: 1.json to 100.json, exact copies, and collection.json.
    const names = readdirSync(p.ipfsMetadata).sort();
    assert.equal(names.length, TOTAL + 1);
    for (let n = 1; n <= TOTAL; n++) assert.ok(readFileSync(join(p.ipfsMetadata, `${n}.json`)).equals(readFileSync(join(p.metadata, `${pad(n)}.json`))));
    // collection.json is what build-assets serves at /meta/collection.json, with the picture on IPFS.
    const siteCollection = json(join(root, 'site', 'public', 'meta', 'collection.json'));
    const ipfsCollection = json(join(p.ipfsMetadata, 'collection.json'));
    assert.deepEqual(Object.keys(ipfsCollection), Object.keys(siteCollection));
    assert.deepEqual({ ...ipfsCollection, image: null }, { ...siteCollection, image: null });
    assert.equal(ipfsCollection.image, `ipfs://${IMG}/016.png`);
    assert.equal(ipfsCollection.external_link, 'https://street-splatz.pages.dev');
    // The fingerprint follows the documented method, build-assets agrees, and it changed.
    assert.equal(json(p.provenance).provenance, provenanceOf(p));
    assert.equal(json(join(root, 'site', 'public', 'cards.json')).provenance, provenanceOf(p));
    assert.notEqual(r.provenance, before);
    // The site's own card files still point at the site.
    assert.equal(json(join(root, 'site', 'public', 'meta', '1.json')).image, 'https://street-splatz.pages.dev/img/001.png');
    // Deterministic: a second run writes the same bytes.
    const snapshot = readdirSync(p.ipfsMetadata).map((f) => readFileSync(join(p.ipfsMetadata, f)).toString('base64')).join();
    const again = prepare({ root, imagesCid: IMG, siteUrl: 'https://street-splatz.pages.dev', quiet: true });
    assert.equal(again.rewritten, 0);
    assert.equal(again.provenance, r.provenance);
    assert.equal(readdirSync(p.ipfsMetadata).map((f) => readFileSync(join(p.ipfsMetadata, f)).toString('base64')).join(), snapshot);
  });

  test('checks everything before it writes anything: a refusal leaves the repo as it was', () => {
    const root = copyRepo();
    const p = paths(root);
    const snapshot = () => readdirSync(p.metadata).sort().map((f) => `${f}:${readFileSync(join(p.metadata, f)).toString('base64')}`).join();
    const prov = readFileSync(p.provenance, 'utf8');
    // A file in assets/metadata that is not a card.
    writeFileSync(join(p.metadata, 'notes.txt'), 'hello');
    const before = snapshot();
    assert.throws(() => prepare({ root, imagesCid: IMG, quiet: true }), /not cards: notes\.txt\. Nothing was changed/);
    assert.equal(snapshot(), before);
    rmSync(join(p.metadata, 'notes.txt'));
    // Card 50 is broken (two image lines): cards 1 to 49 are not rewritten either.
    const card50 = readFileSync(join(p.metadata, '050.json'), 'utf8');
    writeFileSync(join(p.metadata, '050.json'), card50.replace(/(\n {2}"image".*)\n/, '$1$1\n'));
    const before2 = snapshot();
    assert.throws(() => prepare({ root, imagesCid: IMG, quiet: true }), /050\.json must have exactly one line.*Nothing was changed/);
    assert.equal(snapshot(), before2);
    assert.match(readFileSync(join(p.metadata, '001.json'), 'utf8'), /REPLACE_CID/);
    assert.equal(readFileSync(p.provenance, 'utf8'), prov);
    assert.throws(() => readdirSync(p.ipfsMetadata), /ENOENT/);
  });

  test('refuses a missing or bad images CID', () => {
    const root = copyRepo();
    assert.throws(() => prepare({ root, quiet: true }), /No images folder CID/);
    for (const bad of ['REPLACE_CID', 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy', `${IMG}/`]) {
      assert.throws(() => prepare({ root, imagesCid: bad, quiet: true }), /not an IPFS folder CID/, bad);
    }
    assert.throws(() => prepare({ root, imagesCid: IMG, siteUrl: 'http://localhost:5173', quiet: true }), /must look like/);
  });
});

describe('ipfs:upload with a fake Pinata', () => {
  let fake;
  before(async () => { fake = await startFakePinata(); });
  after(() => fake.close());

  test('a dry run sends nothing and a wrong folder is refused', async () => {
    const root = copyRepo();
    const lines = [];
    await upload({ root, api: fake.url, dryRun: true, log: (l) => lines.push(l) });
    assert.equal(fake.log.posts.length, 0);
    assert.equal(fake.log.pinListCalls, 0);
    const local = await folderCid(readContents(folderFiles(paths(root).png, imageNames())), 'kubo');
    assert.ok(lines.some((l) => l.includes(local)), 'prints the expected CID');
    // 101 pictures, or 99: refused before anything is sent.
    writeFileSync(join(root, 'assets', 'png', '101.png'), 'x');
    await assert.rejects(upload({ root, api: fake.url, log: quiet }), /must hold exactly 100 files/);
    rmSync(join(root, 'assets', 'png', '101.png'));
    rmSync(join(root, 'assets', 'png', '050.png'));
    await assert.rejects(upload({ root, api: fake.url, log: quiet }), /Missing: 050.png/);
    assert.equal(fake.log.posts.length, 0);
  });

  test('uploads both folders, records them, and never sends them twice', async () => {
    const root = copyRepo();
    const p = paths(root);
    const postsBefore = fake.log.posts.length;
    const state = await upload({ root, api: fake.url, log: quiet });
    const posts = fake.log.posts.slice(postsBefore);
    assert.equal(posts.length, 2);
    // The form layout Pinata documents for folders.
    assert.deepEqual(posts[0].folders, ['street-splatz-images']);
    assert.equal(posts[0].fileNames.length, 100);
    assert.equal(posts[0].fileNames[0], 'street-splatz-images/001.png');
    assert.deepEqual(posts[0].options, { cidVersion: 1 });
    assert.deepEqual(posts[0].metadata, { name: 'street-splatz-images' });
    assert.deepEqual(posts[1].folders, ['street-splatz-metadata']);
    assert.equal(posts[1].fileNames.length, 101);
    assert.ok(posts[1].fileNames.includes('street-splatz-metadata/collection.json'));
    assert.equal(fake.log.authHeaders, 0, 'no Authorization header: the proxy adds the key');
    // CIDs: real ones, and the same as worked out here.
    const ipfs = json(p.ipfsJson);
    assert.equal(ipfs.images.cid, ipfs.images.expectedCids.kubo);
    assert.equal(ipfs.metadata.cid, ipfs.metadata.expectedCids.kubo);
    assert.equal(ipfs.images.cidMatchesLocal, 'kubo');
    assert.equal(ipfs.images.files.length, 100);
    assert.equal(ipfs.metadata.files.length, 101);
    assert.equal(ipfs.images.files[0].sha256.length, 64);
    assert.equal(ipfs.baseUri, `ipfs://${ipfs.metadata.cid}/`);
    assert.equal(ipfs.provenance, json(p.provenance).provenance);
    assert.equal(state.metadata.status, 'uploaded');
    // The card files point at the uploaded pictures.
    assert.equal(json(join(p.ipfsMetadata, '1.json')).image, `ipfs://${ipfs.images.cid}/001.png`);
    // Again: nothing is sent.
    await upload({ root, api: fake.url, log: quiet });
    assert.equal(fake.log.posts.length, postsBefore + 2);
    // Files changed after the upload: refused, nothing sent.
    writeFileSync(join(p.png, '001.png'), Buffer.concat([readFileSync(join(p.png, '001.png')), Buffer.from('x')]));
    await assert.rejects(upload({ root, api: fake.url, log: quiet }), /have changed since/);
    assert.equal(fake.log.posts.length, postsBefore + 2);
  });

  test('a crash mid upload is picked up from Pinata, not sent again', async () => {
    const crashy = await startFakePinata({ dropResponseOnce: true });
    try {
      const root = copyRepo();
      await assert.rejects(upload({ root, api: crashy.url, log: quiet }), /did not finish/);
      assert.equal(json(paths(root).ipfsJson).images.status, 'sending');
      assert.equal(crashy.log.posts.length, 1);
      await upload({ root, api: crashy.url, log: quiet });
      // One POST for the pictures in all, one for the card files.
      assert.equal(crashy.log.posts.filter((x) => x.folders[0] === 'street-splatz-images').length, 1);
      assert.equal(crashy.log.posts.length, 2);
      assert.equal(json(paths(root).ipfsJson).images.foundBy, 'pinList');
    } finally { await crashy.close(); }
  });

  test('an unconfirmed upload that Pinata does not list needs --retry-unconfirmed', async () => {
    const root = copyRepo();
    const p = paths(root);
    writeFileSync(p.ipfsJson, JSON.stringify({ images: { status: 'sending', startedAt: '2026-12-01T00:00:00Z' } }));
    const empty = await startFakePinata();
    try {
      await assert.rejects(upload({ root, api: empty.url, log: quiet }), /--retry-unconfirmed/);
      assert.equal(empty.log.posts.length, 0);
      await upload({ root, api: empty.url, retryUnconfirmed: true, log: quiet });
      assert.equal(empty.log.posts.length, 2);
    } finally { await empty.close(); }
  });

  test('a Pinata that chunks the newer way still matches, and an unknown CID stops before the card files', async () => {
    const newer = await startFakePinata({ profile: 'unixfs-v1-2025' });
    try {
      const root = copyRepo();
      await upload({ root, api: newer.url, log: quiet });
      assert.equal(json(paths(root).ipfsJson).images.cidMatchesLocal, 'unixfs-v1-2025');
    } finally { await newer.close(); }
    const odd = await startFakePinata({ cidOverride: 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi' });
    try {
      const root = copyRepo();
      await assert.rejects(upload({ root, api: odd.url, log: quiet }), /did not match .* Run npm run ipfs:verify -- images/);
      assert.equal(odd.log.posts.length, 1);
      assert.equal(json(paths(root).ipfsJson).images.cidMatchesLocal, null);
      // The card files were not touched.
      assert.match(readFileSync(join(root, 'assets', 'metadata', '001.json'), 'utf8'), /REPLACE_CID/);
    } finally { await odd.close(); }
  });
});

describe('ipfs:upload refusals that keep a person in the loop', () => {
  test('an answer that is not a CIDv1 folder is recorded, and never sent again', async () => {
    const v0 = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
    const odd = await startFakePinata({ cidOverride: v0 });
    try {
      const root = copyRepo();
      await assert.rejects(upload({ root, api: odd.url, log: quiet }), /not a CIDv1 folder.*recorded in assets\/ipfs\.json as unconfirmed.*Do not upload it again/);
      const rec = json(paths(root).ipfsJson).images;
      assert.equal(rec.status, 'unconfirmed');
      assert.equal(rec.cid, v0);
      assert.equal(odd.log.posts.length, 1);
      // The next run asks Pinata about that CID, sends nothing, and does not offer --retry-unconfirmed.
      for (const retryUnconfirmed of [false, true]) {
        const err = await upload({ root, api: odd.url, retryUnconfirmed, log: quiet }).then(() => null, (e) => e);
        assert.ok(err, 'refused');
        assert.match(err.message, /Pinata lists it as pinned.*Look in Pinata's Files list for "street-splatz-images"/);
        assert.doesNotMatch(err.message, /--retry-unconfirmed/);
      }
      assert.equal(odd.log.posts.length, 1);
      assert.ok(odd.log.pinListCids.includes(v0));
    } finally { await odd.close(); }
  });

  test('a key without the pinList permission stops before anything is sent, and says which permissions are needed', async () => {
    const scoped = await startFakePinata({ pinListStatus: 403 });
    try {
      const root = copyRepo();
      await assert.rejects(upload({ root, api: scoped.url, log: quiet }), /HTTP 403.*pinFileToIPFS \(Pinning\) and pinList \(Data\).*Nothing was sent/);
      assert.equal(scoped.log.posts.length, 0);
      // Nothing was written either: no 'sending' state that a later run would have to clear up.
      assert.throws(() => readFileSync(paths(root).ipfsJson), /ENOENT/);
    } finally { await scoped.close(); }
  });
});

describe('the build check of assets/ipfs.json', () => {
  const IMG2 = 'bafybeicsof25lrr2433nnwzqdvdn3wn5mifrhjc3exmejpugmrxkd2ff3e';
  const META2 = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi';
  const fixture = async () => {
    const dir = mkdtempSync(join(tmpdir(), 'splatz-record-'));
    temps.push(dir);
    return writeIpfsFixture({ sourceAssets: join(REPO, 'assets'), dir: join(dir, 'assets'), imagesCid: IMG2, metadataCid: META2, siteUrl: 'https://street-splatz.pages.dev' });
  };
  const buildCheck = (assetsDir) => {
    try {
      execFileSync(process.execPath, [join(REPO, 'scripts', 'check-build-env.mjs'), '--assets-dir', assetsDir], { stdio: 'pipe', env: { ...process.env, SPLATZ_IPFS_FILE: '', SPLATZ_ASSETS_DIR: '' } });
      return { ok: true, text: '' };
    } catch (err) { return { ok: false, text: String(err.stderr) }; }
  };
  const edit = (file, fn) => writeFileSync(file, JSON.stringify(fn(JSON.parse(readFileSync(file, 'utf8'))), null, 2));

  test('a complete record passes, and the real build accepts it', async () => {
    const f = await fixture();
    const r = ipfsRecordCheck({ assetsDir: f.assetsDir });
    assert.deepEqual(r.problems, []);
    assert.equal(r.embed.ready, true);
    assert.equal(r.embed.provenance, f.provenance);
    assert.equal(r.embed.sha256.card1.length, 64);
    assert.equal(buildCheck(f.assetsDir).ok, true);
  });

  test('a record that does not match the card files stops the build', async () => {
    const cases = [
      ['the old fingerprint in ipfs.json', (f) => edit(f.ipfsFile, (j) => ({ ...j, provenance: json(join(copyRepo(), 'assets', 'provenance.json')).provenance })), /assets\/ipfs\.json says the card fingerprint is/],
      ['ipfs.json committed without the rewritten card files', (f) => cpSync(join(copyRepo(), 'assets', 'metadata'), join(f.assetsDir, 'metadata'), { recursive: true }), /do not point at ipfs:\/\//],
      ['a stale assets/provenance.json', (f) => edit(join(f.assetsDir, 'provenance.json'), (j) => ({ ...j, provenance: `0x${'0'.repeat(63)}1` })), /assets\/provenance\.json says/],
      ['the card files folder still sending', (f) => edit(f.ipfsFile, (j) => ({ ...j, metadata: { ...j.metadata, status: 'sending' } })), /metadata folder is "sending"/],
      ['no images folder', (f) => edit(f.ipfsFile, (j) => ({ ...j, images: null })), /images folder is "missing"/],
      ['a picture changed after the upload', (f) => {
        rmSync(join(f.assetsDir, 'png'));
        cpSync(join(REPO, 'assets', 'png'), join(f.assetsDir, 'png'), { recursive: true });
        writeFileSync(join(f.assetsDir, 'png', '007.png'), Buffer.concat([readFileSync(join(REPO, 'assets', 'png', '007.png')), Buffer.from('x')]));
      }, /picture\(s\) are not the ones recorded as uploaded \(007\)/],
      ['a collection.json that was not uploaded', (f) => writeFileSync(join(f.assetsDir, 'ipfs-metadata', 'collection.json'), '{}'), /collection\.json is not the one recorded/],
    ];
    for (const [name, spoil, message] of cases) {
      const f = await fixture();
      spoil(f);
      const r = ipfsRecordCheck({ assetsDir: f.assetsDir });
      assert.equal(r.embed.ready, false, name);
      assert.ok(r.problems.some((x) => message.test(x)), `${name}: ${r.problems.join(' | ')}`);
      const built = buildCheck(f.assetsDir);
      assert.equal(built.ok, false, name);
      assert.match(built.text, message, name);
    }
  });

  test('a finished fake upload passes the build check on its own copy', async () => {
    const fake = await startFakePinata();
    try {
      const root = copyRepo();
      await upload({ root, api: fake.url, log: quiet });
      assert.deepEqual(ipfsRecordCheck({ assetsDir: join(root, 'assets') }).problems, []);
      assert.equal(buildCheck(join(root, 'assets')).ok, true);
    } finally { await fake.close(); }
  });
});

describe('ipfs:verify with fake gateways', () => {
  let a; let b; let c; let root;
  const fast = { tries: 2, backoffMs: 10, timeoutMs: 5_000 };
  before(async () => {
    a = await startFakePinata();
    // Two more "gateways" onto the same pins.
    b = await startFakePinata({ pins: a.opts.pins });
    c = await startFakePinata({ pins: a.opts.pins });
    root = copyRepo();
    await upload({ root, api: a.url, log: quiet });
  });
  after(async () => { await a.close(); await b.close(); await c.close(); });

  test('every one of the 201 files matches on two gateways', async () => {
    const r = await verify({ root, gateways: [a.gateway, b.gateway], fetchOptions: fast, log: quiet });
    assert.equal(r.ok, true);
    assert.equal(r.parts.images.passed, 100);
    assert.equal(r.parts.images.matchedTwice, 100);
    assert.equal(r.parts.metadata.passed, 101);
    assert.equal(r.parts.metadata.matchedTwice, 101);
    assert.deepEqual(r.parts.images.perGateway, { [a.gateway]: 100, [b.gateway]: 100 });
    assert.ok(json(paths(root).ipfsJson).metadata.verifiedAt);
  });

  test('a busy or dead gateway is retried or skipped, and the next one in order fills in', async () => {
    b.opts.down = true;
    c.opts.busyFirst = 3;
    try {
      const r = await verify({ root, parts: ['metadata'], gateways: [a.gateway, b.gateway, c.gateway], fetchOptions: fast, log: quiet });
      assert.equal(r.ok, true);
      assert.equal(r.parts.metadata.perGateway[c.gateway], 101);
      assert.equal(r.parts.metadata.matchedTwice, 101);
    } finally { b.opts.down = false; c.opts.busyFirst = 0; }
  });

  test('one gateway with the recorded bytes is a pass when the others are rate limited or down, and the count says so', async () => {
    b.opts.busyAlways = true;
    c.opts.down = true;
    const lines = [];
    try {
      const getsBefore = b.log.gets.length;
      const r = await verify({ root, parts: ['metadata'], gateways: [a.gateway, b.gateway, c.gateway], concurrency: 2, fetchOptions: fast, log: (l) => lines.push(l) });
      assert.equal(r.ok, true);
      assert.equal(r.parts.metadata.passed, 101);
      assert.equal(r.parts.metadata.matchedTwice, 0);
      assert.equal(r.parts.metadata.perGateway[a.gateway], 101);
      assert.ok(Object.values(r.parts.metadata.matches).every((n) => n === 1));
      // The rate limited gateway was asked a bounded number of times per file (fast: 2 tries), with a pause between.
      assert.equal(b.log.gets.length - getsBefore, 101 * fast.tries);
      assert.ok(lines.some((l) => l.includes('101 of 101 files matched sha256 on at least 1 gateway (0 of them on 2). PASS')), lines.join('\n'));
    } finally { b.opts.busyAlways = false; c.opts.down = false; }
  });

  test('no gateway with the recorded bytes fails the check', async () => {
    a.opts.down = true;
    b.opts.busyAlways = true;
    try {
      const r = await verify({ root, parts: ['metadata'], gateways: [a.gateway, b.gateway], fetchOptions: fast, log: quiet });
      assert.equal(r.ok, false);
      assert.equal(r.parts.metadata.passed, 0);
      assert.match(r.parts.metadata.problems.find((x) => x.startsWith('1.json')), /matched on 0 gateways, needs at least 1\..*HTTP 504.*HTTP 429/);
    } finally { a.opts.down = false; b.opts.busyAlways = false; }
  });

  test('different bytes from any gateway fail the check, even when two others match', async () => {
    const cid = json(paths(root).ipfsJson).images.cid;
    c.opts.corrupt = { cid, name: '042.png' };
    try {
      const r = await verify({ root, parts: ['images'], gateways: [c.gateway, a.gateway, b.gateway], fetchOptions: fast, log: quiet });
      assert.equal(r.ok, false);
      assert.equal(r.parts.images.matches['042.png'], 2);
      assert.ok(r.parts.images.problems.some((x) => x.startsWith('042.png') && x.includes('different bytes')));
      // The same with the only matching gateway first: one match does not excuse a wrong copy.
      const one = await verify({ root, parts: ['images'], gateways: [a.gateway, c.gateway], fetchOptions: fast, log: quiet });
      assert.equal(one.ok, false);
      assert.ok(one.parts.images.problems.some((x) => x.startsWith('042.png') && x.includes('different bytes')));
    } finally { c.opts.corrupt = null; }
  });

  test('a card file that does not point at the pictures folder fails the check', async () => {
    const p = paths(root);
    const file = join(p.ipfsMetadata, '5.json');
    const good = readFileSync(file);
    writeFileSync(file, good.toString().replace(/ipfs:\/\/[^/]+\/005/, `ipfs://${IMG}/005`));
    try {
      const r = await verify({ root, parts: ['metadata'], gateways: [a.gateway, b.gateway], fetchOptions: fast, log: quiet });
      assert.equal(r.ok, false);
      assert.ok(r.parts.metadata.problems.some((x) => x.startsWith('5.json')));
    } finally { writeFileSync(file, good); }
  });
});
