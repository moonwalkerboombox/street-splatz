// The card set and its IPFS record, with no network and no packages outside Node, so the real build
// (scripts/check-build-env.mjs), the site build (site/vite.config.js) and the IPFS scripts share one set of rules.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const TOTAL = 100;
export const pad = (n) => String(n).padStart(3, '0');
export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
export const PROVENANCE_METHOD = 'sha256 over concatenated sha256 hex of png NNN then metadata NNN, cards 001 to 100, source files in assets/';
// Folder CIDs as an IPFS upload gives them: CIDv0 (Qm...) or CIDv1 dag-pb in base32 (bafy...).
export const FOLDER_CID = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|bafy[a-z2-7]{55})$/;

// The card fingerprint by the documented method, over assets/png and assets/metadata in assetsDir.
export function provenanceOf(assetsDir) {
  const parts = [];
  for (let n = 1; n <= TOTAL; n++) {
    parts.push(sha256(readFileSync(join(assetsDir, 'png', `${pad(n)}.png`))), sha256(readFileSync(join(assetsDir, 'metadata', `${pad(n)}.json`))));
  }
  return `0x${sha256(Buffer.from(parts.join('')))}`;
}

const IMAGE_LINE = (n) => new RegExp(`^  "image": "ipfs://[^"/]+/${pad(n)}\\.png",$`);

// The new text of one metadata file with its image line pointing at the images folder, and proof that
// nothing else changed. Throws on anything unexpected. changedLines is 0 when it already pointed there.
export function retarget(text, n, imagesCid) {
  const lines = text.split('\n');
  const at = lines.map((l, i) => (IMAGE_LINE(n).test(l) ? i : -1)).filter((i) => i >= 0);
  if (at.length !== 1) throw new Error(`assets/metadata/${pad(n)}.json must have exactly one line like  "image": "ipfs://<CID>/${pad(n)}.png", (found ${at.length}).`);
  const out = [...lines];
  out[at[0]] = `  "image": "ipfs://${imagesCid}/${pad(n)}.png",`;
  const next = out.join('\n');
  // The diff check: same number of lines, and every line but the image line is the same.
  const after = next.split('\n');
  if (after.length !== lines.length) throw new Error(`card ${n}: line count changed`);
  const changed = after.map((l, i) => (l !== lines[i] ? i : -1)).filter((i) => i >= 0);
  if (changed.some((i) => i !== at[0])) throw new Error(`card ${n}: a line other than the image line changed`);
  const a = JSON.parse(text); const b = JSON.parse(next);
  if (b.image !== `ipfs://${imagesCid}/${pad(n)}.png`) throw new Error(`card ${n}: image line did not come out right`);
  if (JSON.stringify({ ...a, image: null }) !== JSON.stringify({ ...b, image: null })) throw new Error(`card ${n}: a field other than image changed`);
  return { text: next, changedLines: changed.length };
}

// Does assets/ipfs.json describe exactly the card files this build fingerprints? A build that writes the
// fingerprint for good must only ever pair it with the folders those very files were uploaded as.
// Returns { exists, problems, embed }. embed is what the owner page gets: the two folder CIDs, the recorded
// fingerprint, the sha256 of the files the page checks through the gateways, and ready (no problems).
export function ipfsRecordCheck({ assetsDir, ipfsFile = join(assetsDir, 'ipfs.json') }) {
  if (!existsSync(ipfsFile)) return { exists: false, problems: [], embed: {} };
  const problems = [];
  let rec;
  try { rec = JSON.parse(readFileSync(ipfsFile, 'utf8')); } catch { return { exists: true, problems: ['assets/ipfs.json is not valid JSON.'], embed: {} }; }
  const cidOf = (part) => (typeof rec?.[part]?.cid === 'string' ? rec[part].cid : '');
  for (const part of ['images', 'metadata']) {
    const cid = cidOf(part);
    if (rec?.[part]?.status !== 'uploaded') problems.push(`assets/ipfs.json: the ${part} folder is "${rec?.[part]?.status || 'missing'}", not "uploaded". Finish npm run ipfs:upload first.`);
    if (cid && !FOLDER_CID.test(cid)) problems.push(`assets/ipfs.json has "${cid}" as the ${part} folder. That is not a folder CID.`);
    if (!cid) problems.push(`assets/ipfs.json has no ${part} folder CID.`);
  }
  const imagesCid = cidOf('images');
  const metadataCid = cidOf('metadata');
  const recorded = (part) => new Map((Array.isArray(rec?.[part]?.files) ? rec[part].files : []).map((f) => [f.name, f.sha256]));
  const images = recorded('images');
  const metadata = recorded('metadata');
  if (images.size !== TOTAL) problems.push(`assets/ipfs.json lists ${images.size} uploaded pictures, not ${TOTAL}.`);
  if (metadata.size !== TOTAL + 1) problems.push(`assets/ipfs.json lists ${metadata.size} uploaded card files, not ${TOTAL + 1}.`);

  // Every picture and card file here is byte for byte the one that was uploaded, and every card points at the images folder.
  const wrong = { png: [], meta: [], line: [] };
  for (let n = 1; n <= TOTAL; n++) {
    const png = join(assetsDir, 'png', `${pad(n)}.png`);
    const meta = join(assetsDir, 'metadata', `${pad(n)}.json`);
    if (!existsSync(png) || images.get(`${pad(n)}.png`) !== sha256(readFileSync(png))) wrong.png.push(pad(n));
    if (!existsSync(meta)) { wrong.meta.push(pad(n)); continue; }
    const bytes = readFileSync(meta);
    if (metadata.get(`${n}.json`) !== sha256(bytes)) wrong.meta.push(pad(n));
    let image = null;
    try { image = JSON.parse(bytes).image; } catch { /* counted below */ }
    if (image !== `ipfs://${imagesCid}/${pad(n)}.png`) wrong.line.push(pad(n));
  }
  const list = (a) => `${a.slice(0, 5).join(', ')}${a.length > 5 ? ` and ${a.length - 5} more` : ''}`;
  if (wrong.png.length) problems.push(`assets/png: ${wrong.png.length} picture(s) are not the ones recorded as uploaded (${list(wrong.png)}).`);
  if (wrong.meta.length) problems.push(`assets/metadata: ${wrong.meta.length} card file(s) are not the ones recorded as uploaded (${list(wrong.meta)}).`);
  if (wrong.line.length) problems.push(`assets/metadata: ${wrong.line.length} card file(s) do not point at ipfs://${imagesCid}/NNN.png (${list(wrong.line)}). Run npm run ipfs:upload to finish preparing them.`);
  const collectionFile = join(assetsDir, 'ipfs-metadata', 'collection.json');
  if (!existsSync(collectionFile)) problems.push('assets/ipfs-metadata/collection.json is missing.');
  else {
    const bytes = readFileSync(collectionFile);
    if (metadata.get('collection.json') !== sha256(bytes)) problems.push('assets/ipfs-metadata/collection.json is not the one recorded as uploaded.');
    let image = null;
    try { image = JSON.parse(bytes).image; } catch { /* below */ }
    if (typeof image !== 'string' || !image.startsWith(`ipfs://${imagesCid}/`)) problems.push(`assets/ipfs-metadata/collection.json does not point at the images folder ipfs://${imagesCid}/.`);
  }

  // The fingerprint: the recorded one, the one in assets/provenance.json and the one worked out here must be one value.
  let computed = null;
  try { computed = provenanceOf(assetsDir); } catch (err) { problems.push(`The card fingerprint could not be worked out: ${err.message}`); }
  const provFile = join(assetsDir, 'provenance.json');
  const inFile = existsSync(provFile) ? String(JSON.parse(readFileSync(provFile, 'utf8')).provenance || '').toLowerCase() : '';
  const inRecord = typeof rec?.provenance === 'string' ? rec.provenance.toLowerCase() : '';
  if (!inRecord) problems.push('assets/ipfs.json has no card fingerprint (provenance).');
  else if (computed && inRecord !== computed) problems.push(`assets/ipfs.json says the card fingerprint is ${inRecord}, but the card files here give ${computed}.`);
  if (computed && inFile !== computed) problems.push(`assets/provenance.json says ${inFile || 'nothing'}, but the card files here give ${computed}. Run npm run build:assets.`);
  if (rec?.baseUri && rec.baseUri !== `ipfs://${metadataCid}/`) problems.push(`assets/ipfs.json has the base URI ${rec.baseUri}, not ipfs://${metadataCid}/.`);

  const embed = {
    metadataCid, imagesCid, provenance: inRecord,
    sha256: { card1: metadata.get('1.json') || '', collection: metadata.get('collection.json') || '', image1: images.get('001.png') || '' },
    ready: problems.length === 0,
    problems: problems.slice(0, 5),
  };
  return { exists: true, problems, embed };
}
