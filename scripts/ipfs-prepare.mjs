// npm run ipfs:prepare [-- <images folder CID>] [--site-url https://...]
//
// Gets the card files ready for IPFS once the pictures are on IPFS. Uses no network.
// 1. Points the image line of every assets/metadata/NNN.json at ipfs://<images CID>/NNN.png. Nothing else in
//    those files changes: every other line is checked to be byte for byte the same.
// 2. Writes assets/ipfs-metadata/, the folder that goes to IPFS as the card files: 1.json to 100.json (exact
//    copies of assets/metadata/001.json to 100.json) and collection.json (the same as the site's, with an ipfs image).
// 3. Works out the card fingerprint again (assets/provenance.json) by the documented method, runs build-assets
//    and checks both give the same fingerprint.
// The images CID comes from the command line, or else from assets/ipfs.json (written by npm run ipfs:upload).
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COLLECTION_IMAGE_CARD, collectionJson } from './lib/collection.mjs';
import { FOLDER_CID, PROVENANCE_METHOD, provenanceOf as provenanceOfAssets, retarget } from './lib/cardset.mjs';
import { DEFAULT_SITE_URL, REPO, TOTAL, pad, parseArgs, paths, readIpfsJson } from './ipfs/lib.mjs';

export { retarget };
// sha256 over the sha256 hex of png NNN then metadata NNN, cards 001 to 100 (the method in assets/provenance.json).
export const provenanceOf = (p) => provenanceOfAssets(dirname(p.png));

export function prepare({ root = REPO, imagesCid, siteUrl, quiet = false } = {}) {
  const p = paths(root);
  const say = (...a) => { if (!quiet) console.log(...a); };
  const cid = imagesCid || readIpfsJson(p).images?.cid;
  if (!cid) throw new Error('No images folder CID. Pass it (npm run ipfs:prepare -- bafy...) or run npm run ipfs:upload first.');
  if (!FOLDER_CID.test(cid)) throw new Error(`"${cid}" is not an IPFS folder CID (bafy... or Qm...).`);
  const site = (siteUrl || DEFAULT_SITE_URL).replace(/\/+$/, '');
  if (!/^https:\/\/[^/]+$/.test(site)) throw new Error(`The site address "${site}" must look like https://example.com.`);

  const before = JSON.parse(readFileSync(p.provenance, 'utf8')).provenance;
  // Everything is checked before anything is written, so a refusal leaves the repo exactly as it was.
  const extra = readdirSync(p.metadata).filter((f) => !/^\d{3}\.json$/.test(f) || Number(f.slice(0, 3)) < 1 || Number(f.slice(0, 3)) > TOTAL);
  if (extra.length) throw new Error(`assets/metadata has files that are not cards: ${extra.join(', ')}. Nothing was changed.`);
  const planned = [];
  for (let n = 1; n <= TOTAL; n++) {
    const file = join(p.metadata, `${pad(n)}.json`);
    let result;
    try { result = retarget(readFileSync(file, 'utf8'), n, cid); } catch (err) { throw new Error(`${err.message} Nothing was changed.`); }
    planned.push({ file, ...result });
  }
  let rewritten = 0;
  for (const { file, text, changedLines } of planned) {
    if (changedLines) { writeFileSync(file, text); rewritten++; }
  }

  // The card files folder, written from scratch so nothing old is left in it.
  rmSync(p.ipfsMetadata, { recursive: true, force: true });
  mkdirSync(p.ipfsMetadata, { recursive: true });
  for (let n = 1; n <= TOTAL; n++) writeFileSync(join(p.ipfsMetadata, `${n}.json`), readFileSync(join(p.metadata, `${pad(n)}.json`)));
  writeFileSync(join(p.ipfsMetadata, 'collection.json'), collectionJson({ image: `ipfs://${cid}/${COLLECTION_IMAGE_CARD}.png`, externalLink: site }));

  const provenance = provenanceOf(p);
  writeFileSync(p.provenance, JSON.stringify({ provenance, method: PROVENANCE_METHOD }, null, 2) + '\n');
  // build-assets checks the whole set (sizes, rarity split) and writes the fingerprint too. Both must agree.
  execFileSync(process.execPath, [join(REPO, 'scripts', 'build-assets.mjs'), '--root', root], {
    stdio: quiet ? 'ignore' : 'inherit', env: { ...process.env, SITE_URL: process.env.SITE_URL || site },
  });
  const built = JSON.parse(readFileSync(p.provenance, 'utf8')).provenance;
  if (built !== provenance) throw new Error(`build-assets gave fingerprint ${built}, this script ${provenance}. Stop and look.`);

  say(`Images folder: ipfs://${cid}/`);
  say(`Metadata files changed: ${rewritten} of ${TOTAL} (image line only, checked line by line).`);
  say(`Card files folder ready: assets/ipfs-metadata (${TOTAL} cards and collection.json, collection links ${site}).`);
  say(`Card fingerprint: ${before}${before === provenance ? ' (unchanged)' : ` -> ${provenance}`}`);
  return { imagesCid: cid, rewritten, provenance, before, siteUrl: site };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = parseArgs();
  try {
    prepare({ root: args.root || REPO, imagesCid: args._[0] || args['images-cid'], siteUrl: args['site-url'] || process.env.SITE_URL });
  } catch (err) {
    console.error(`ipfs:prepare stopped: ${err.message}`);
    process.exit(1);
  }
}
