// npm run ipfs:upload [-- --dry-run] [--retry-unconfirmed] [--site-url https://...]
//
// Puts the card art and then the card files on IPFS through Pinata, and records both folders in assets/ipfs.json.
//   1. assets/png (exactly 001.png to 100.png) as one folder.
//   2. npm run ipfs:prepare with that folder's CID (points every card at ipfs://<images CID>/NNN.png).
//   3. assets/ipfs-metadata (exactly 1.json to 100.json and collection.json) as one folder.
// Pinata's endpoint for folders is POST https://api.pinata.cloud/pinning/pinFileToIPFS: one "file" form field per
// file, named <folder>/<file>, plus pinataMetadata {"name"} and pinataOptions {"cidVersion":1}.
// The API key is added by the network proxy, so this script sends no Authorization header. The key needs two
// permissions: pinFileToIPFS (Pinning, to upload) and pinList (Data, the read-only check before each upload).
//
// Safe to run again: a folder already recorded as uploaded is never sent again, and a run that stopped mid
// upload asks Pinata (a read) whether the folder arrived before sending anything.
// Each folder's CID is also worked out here first, so Pinata's answer can be checked against it.
// --dry-run uses no network at all: it checks the folders and prints the CIDs it expects.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ipfsRecordCheck } from './lib/cardset.mjs';
import { prepare } from './ipfs-prepare.mjs';
import {
  CID_PROFILES, PARTS, REPO, folderCid, folderFiles, isFolderCidV1, parseArgs, paths, readContents, readIpfsJson, rel,
  useProxyFromEnv, writeIpfsJson,
} from './ipfs/lib.mjs';

const ENDPOINT = '/pinning/pinFileToIPFS';

async function expectedCids(contents) {
  const out = {};
  for (const profile of Object.keys(CID_PROFILES)) out[profile] = await folderCid(contents, profile);
  return out;
}

// A read only question to Pinata: is a folder with this CID pinned already?
async function pinnedAlready(api, cid) {
  const res = await fetch(`${api}/data/pinList?cid=${encodeURIComponent(cid)}&status=pinned&pageLimit=1`);
  if (res.status === 401 || res.status === 403) {
    throw new Error(`Pinata refused the read-only pinList question (HTTP ${res.status}). The API key needs two permissions: pinFileToIPFS (Pinning) and pinList (Data). Make a key with both, save it, and run this again. Nothing was sent.`);
  }
  if (!res.ok) throw new Error(`Pinata pinList answered HTTP ${res.status}. Nothing was sent. Try again in a minute.`);
  const json = await res.json();
  const row = (json.rows || []).find((r) => r.ipfs_pin_hash === cid);
  return row ? { cid, pinSize: row.size ?? null, timestamp: row.date_pinned ?? null } : null;
}

const sameFiles = (a = [], b = []) => a.length === b.length && a.every((f, i) => f.name === b[i].name && f.sha256 === b[i].sha256 && f.bytes === b[i].bytes);
const listOf = (files) => files.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 }));

async function stage({ p, state, part, api, dryRun, retryUnconfirmed, log }) {
  const def = PARTS[part];
  const dir = def.dir(p);
  // Exactly the expected files, or nothing goes anywhere.
  const files = folderFiles(dir, def.names());
  if (files.length !== def.count) throw new Error(`${rel(p, dir)} has ${files.length} files, expected ${def.count}.`);
  const contents = readContents(files);
  const expected = await expectedCids(contents);
  const total = files.reduce((s, f) => s + f.bytes, 0);
  const rec = state[part];
  log(`${part}: ${files.length} files, ${(total / 1e6).toFixed(1)} MB in ${rel(p, dir)}. Expected CID ${expected.kubo} (kubo settings) or ${expected['unixfs-v1-2025']} (unixfs-v1-2025).`);

  const record = (fields) => {
    state[part] = {
      folder: rel(p, dir), name: def.folderName, count: files.length, bytes: total, expectedCids: expected,
      ...fields, files: listOf(files),
    };
    writeIpfsJson(p, state);
  };
  const matchOf = (cid) => Object.entries(expected).find(([, c]) => c === cid)?.[0] || null;

  if (rec?.status === 'uploaded') {
    if (!sameFiles(rec.files, files)) {
      throw new Error(`${part} is recorded as uploaded (${rec.cid}), but the files in ${rel(p, dir)} have changed since. Nothing was sent. If the new files are meant to replace the old ones, a person must decide that and remove "${part}" from assets/ipfs.json first.`);
    }
    log(`${part}: already on IPFS as ${rec.cid}. Not sent again.`);
    return state[part];
  }
  if (dryRun) {
    log(`${part}: dry run. Would send ${files.length} files to ${api}${ENDPOINT} as folder "${def.folderName}" with cidVersion 1.`);
    return null;
  }

  // Pinata once answered with a CID that is not a CIDv1 folder. That folder may well be pinned, so it is never sent
  // again by this script: a person looks in Pinata and decides.
  if (rec?.status === 'unconfirmed') {
    const listed = rec.cid ? await pinnedAlready(api, rec.cid) : null;
    throw new Error(`An earlier upload of ${part} got the answer "${rec.cid}" from Pinata, which is not a CIDv1 folder (bafy...). It is recorded in assets/ipfs.json as unconfirmed${rec.cid ? `, and Pinata ${listed ? 'lists it as pinned' : 'does not list it as pinned'}` : ''}. Nothing was sent. Look in Pinata's Files list for "${def.folderName}" and ask for help before going on. Do not upload it again.`);
  }

  // Before sending: maybe an earlier run got it there and stopped before writing it down.
  for (const cid of new Set(Object.values(expected))) {
    const found = await pinnedAlready(api, cid);
    if (found) {
      record({ status: 'uploaded', cid, pinSize: found.pinSize, timestamp: found.timestamp, cidMatchesLocal: matchOf(cid), foundBy: 'pinList', uploadedAt: new Date().toISOString() });
      log(`${part}: Pinata already has it as ${cid}. Recorded, not sent again.`);
      return state[part];
    }
  }
  if (rec?.status === 'sending' && !retryUnconfirmed) {
    throw new Error(`An earlier upload of ${part} started at ${rec.startedAt} and never finished, and Pinata does not list the expected CID. It may still have arrived under another CID. Look at the Files list in Pinata. Only if ${def.folderName} is not there, run again with --retry-unconfirmed.`);
  }

  record({ status: 'sending', startedAt: new Date().toISOString() });
  const form = new FormData();
  for (const f of contents) form.append('file', new File([f.content], `${def.folderName}/${f.name}`));
  form.append('pinataMetadata', JSON.stringify({ name: def.folderName }));
  form.append('pinataOptions', JSON.stringify({ cidVersion: 1 }));
  log(`${part}: sending ${files.length} files to Pinata...`);
  let res;
  try {
    res = await fetch(`${api}${ENDPOINT}`, { method: 'POST', body: form });
  } catch (err) {
    throw new Error(`${part}: the upload did not finish (${err.message}). Run npm run ipfs:upload again: it asks Pinata first and never sends twice by accident.`);
  }
  const text = await res.text();
  if (!res.ok) {
    // A refusal (bad key, bad form) means nothing was pinned. Anything else may have been, so it stays "sending".
    if (res.status >= 400 && res.status < 500) record({ status: 'failed', failedAt: new Date().toISOString(), httpStatus: res.status });
    throw new Error(`${part}: Pinata answered HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  const json = JSON.parse(text);
  const cid = json.IpfsHash;
  if (!isFolderCidV1(cid)) {
    record({ status: 'unconfirmed', cid: typeof cid === 'string' ? cid : null, pinSize: json.PinSize ?? null, timestamp: json.Timestamp ?? null, answeredAt: new Date().toISOString() });
    throw new Error(`${part}: Pinata answered with "${cid}", which is not a CIDv1 folder (bafy...). It is recorded in assets/ipfs.json as unconfirmed. Look in Pinata's Files list for "${def.folderName}" and ask for help. Do not upload it again.`);
  }
  const match = matchOf(cid);
  record({ status: 'uploaded', cid, pinSize: json.PinSize ?? null, timestamp: json.Timestamp ?? null, isDuplicate: !!json.isDuplicate, cidMatchesLocal: match, uploadedAt: new Date().toISOString() });
  log(match
    ? `${part}: on IPFS as ${cid}. It matches the CID worked out here (${match} settings).`
    : `${part}: on IPFS as ${cid}. WARNING: it does not match either CID worked out here. Run npm run ipfs:verify -- ${part} before going on.`);
  return state[part];
}

export async function upload({ root = REPO, api = process.env.PINATA_API_URL || 'https://api.pinata.cloud', dryRun = false, retryUnconfirmed = false, siteUrl, log = console.log } = {}) {
  const p = paths(root);
  const state = readIpfsJson(p);
  const images = await stage({ p, state, part: 'images', api, dryRun, retryUnconfirmed, log });
  if (dryRun) {
    log('metadata: dry run. Its CID depends on the images CID, so it is worked out after the images are up.');
    return state;
  }
  // The card files point at the images folder for good, so it must be the right one.
  if (!images.cidMatchesLocal && !images.verifiedAt) {
    throw new Error(`The images CID from Pinata (${images.cid}) did not match the one worked out here. Run npm run ipfs:verify -- images. When it passes, run npm run ipfs:upload again.`);
  }
  const prepared = prepare({ root, imagesCid: images.cid, siteUrl: siteUrl || state.siteUrl, quiet: true });
  state.siteUrl = prepared.siteUrl;
  log(`prepare: card files point at ipfs://${images.cid}/. Card fingerprint ${prepared.provenance}.`);
  const metadata = await stage({ p, state, part: 'metadata', api, dryRun, retryUnconfirmed, log });
  state.provenance = prepared.provenance;
  state.baseUri = `ipfs://${metadata.cid}/`;
  writeIpfsJson(p, state);
  // The same check the real build runs: the record, the card files here and the fingerprint must agree.
  const { problems } = ipfsRecordCheck({ assetsDir: join(root, 'assets') });
  if (problems.length) throw new Error(`The upload finished, but assets/ipfs.json does not match the card files here: ${problems.join(' ')}`);
  log(`Done. Contract base URI: ipfs://${metadata.cid}/ . Card fingerprint ${state.provenance}. Next: npm run ipfs:verify.`);
  return state;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  useProxyFromEnv();
  const args = parseArgs();
  upload({ root: args.root || REPO, dryRun: !!args['dry-run'], retryUnconfirmed: !!args['retry-unconfirmed'], siteUrl: args['site-url'] })
    .catch((err) => { console.error(`ipfs:upload stopped: ${err.message}`); process.exit(1); });
}
