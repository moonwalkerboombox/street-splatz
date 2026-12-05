// Shared by the IPFS scripts (prepare, upload, verify). No network here except through fetch,
// and nothing here ever writes to Pinata on its own.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { importer } from 'ipfs-unixfs-importer';
import { fixedSize } from 'ipfs-unixfs-importer/chunker';
import { balanced } from 'ipfs-unixfs-importer/layout';

export const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const TOTAL = 100;
export const pad = (n) => String(n).padStart(3, '0');
export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
// The site address the IPFS collection file links to. It is fixed once uploaded.
export const DEFAULT_SITE_URL = 'https://street-splatz.pages.dev';

// Command line: --root <dir> works on a copy of the repo (the tests use it), other --name value pairs and bare words.
export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) out[k] = v;
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) out[k] = argv[++i];
      else out[k] = true;
    } else out._.push(a);
  }
  return out;
}

export function paths(root = REPO) {
  return {
    root,
    png: join(root, 'assets', 'png'),
    metadata: join(root, 'assets', 'metadata'),
    // The folder that goes to IPFS as the card files: 1.json to 100.json and collection.json.
    ipfsMetadata: join(root, 'assets', 'ipfs-metadata'),
    ipfsJson: join(root, 'assets', 'ipfs.json'),
    provenance: join(root, 'assets', 'provenance.json'),
  };
}

// Node's own fetch ignores HTTPS_PROXY unless NODE_USE_ENV_PROXY is set (Node 22.21 and later).
// When a proxy is configured and that switch is off, run this same script again with it on.
export function useProxyFromEnv() {
  const proxied = process.env.HTTPS_PROXY || process.env.https_proxy;
  if (!proxied || process.env.NODE_USE_ENV_PROXY === '1') return;
  const r = spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit', env: { ...process.env, NODE_USE_ENV_PROXY: '1' } });
  process.exit(r.status ?? 1);
}

// ---------- the two folders ----------

// The files that make up a folder, in name order, with sizes and sha256. Refuses anything unexpected.
export function folderFiles(dir, expectedNames) {
  if (!existsSync(dir)) throw new Error(`${dir} does not exist.`);
  const names = readdirSync(dir).sort();
  const want = [...expectedNames].sort();
  const extra = names.filter((n) => !want.includes(n));
  const missing = want.filter((n) => !names.includes(n));
  if (extra.length || missing.length || names.length !== want.length) {
    throw new Error(`${dir} must hold exactly ${want.length} files. ${missing.length ? `Missing: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '...' : ''}. ` : ''}${extra.length ? `Not expected: ${extra.slice(0, 5).join(', ')}${extra.length > 5 ? '...' : ''}.` : ''}`);
  }
  return names.map((name) => {
    const file = join(dir, name);
    if (!statSync(file).isFile()) throw new Error(`${file} is not a plain file.`);
    const bytes = readFileSync(file);
    if (!bytes.length) throw new Error(`${file} is empty.`);
    return { name, bytes: bytes.length, sha256: sha256(bytes), path: file };
  });
}
export const imageNames = () => Array.from({ length: TOTAL }, (_, i) => `${pad(i + 1)}.png`);
export const metadataNames = () => [...Array.from({ length: TOTAL }, (_, i) => `${i + 1}.json`), 'collection.json'];
export const PARTS = {
  images: { names: imageNames, dir: (p) => p.png, count: TOTAL, folderName: 'street-splatz-images' },
  metadata: { names: metadataNames, dir: (p) => p.ipfsMetadata, count: TOTAL + 1, folderName: 'street-splatz-metadata' },
};

// ---------- CIDs, worked out here with no network ----------

// Two ways an IPFS service may chunk a folder with CIDv1. Pinata does not publish its settings, so the
// upload checks its answer against both and says which one matched.
// kubo: what "ipfs add -r --cid-version=1" gives (256 KiB chunks, raw leaves, 174 links a node).
// unixfs-v1-2025: the newer IPIP-499 profile (1 MiB chunks, raw leaves, 1024 links a node).
export const CID_PROFILES = {
  kubo: { cidVersion: 1, rawLeaves: true, reduceSingleLeafToSelf: true, chunker: () => fixedSize({ chunkSize: 262_144 }), layout: () => balanced({ maxChildrenPerNode: 174 }) },
  'unixfs-v1-2025': { cidVersion: 1, rawLeaves: true, reduceSingleLeafToSelf: true, chunker: () => fixedSize({ chunkSize: 1_048_576 }), layout: () => balanced({ maxChildrenPerNode: 1024 }) },
};

// Blocks are only counted, never kept: the point is the CID.
const nullBlockstore = () => {
  const store = new Map();
  return { store, put: async (cid, bytes) => { store.set(cid.toString(), bytes); return cid; }, get: async (cid) => store.get(cid.toString()), has: async (cid) => store.has(cid.toString()) };
};

// The CID of a folder holding these files ({ name, content: Uint8Array }) at its top level.
// With keep: true it also returns every block, so the fake Pinata server can serve the folder.
export async function folderCid(files, profile = 'kubo', { keep = false } = {}) {
  const p = CID_PROFILES[profile];
  if (!p) throw new Error(`unknown CID profile ${profile}`);
  const blockstore = nullBlockstore();
  let last;
  const entries = files.map((f) => ({ path: f.name, content: f.content }));
  for await (const entry of importer(entries, blockstore, {
    cidVersion: p.cidVersion, rawLeaves: p.rawLeaves, reduceSingleLeafToSelf: p.reduceSingleLeafToSelf,
    chunker: p.chunker(), layout: p.layout(), wrapWithDirectory: true,
  })) last = entry;
  if (!last || last.path !== '') throw new Error('the importer did not give a folder');
  return keep ? { cid: last.cid.toString(), blocks: blockstore.store } : last.cid.toString();
}
export const readContents = (list) => list.map((f) => ({ name: f.name, content: readFileSync(f.path) }));

// ---------- assets/ipfs.json ----------

export function readIpfsJson(p) {
  if (!existsSync(p.ipfsJson)) return { images: null, metadata: null };
  return JSON.parse(readFileSync(p.ipfsJson, 'utf8'));
}
export function writeIpfsJson(p, data) {
  const out = {
    about: 'Where the card files are on IPFS. Written by npm run ipfs:upload and ipfs:verify. The images folder holds 001.png to 100.png. The metadata folder holds 1.json to 100.json and collection.json. The contract base URI is ipfs://<metadata cid>/.',
    ...data,
  };
  writeFileSync(p.ipfsJson, `${JSON.stringify(out, null, 2)}\n`);
}
export const rel = (p, file) => relative(p.root, file);

// Folder CIDs as an upload gives them: CIDv1 dag-pb in base32 (bafy...).
export const isFolderCidV1 = (cid) => typeof cid === 'string' && /^bafy[a-z2-7]{55}$/.test(cid);
