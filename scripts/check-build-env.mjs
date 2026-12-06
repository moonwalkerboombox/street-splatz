// Runs before "npm run build". Stops the build when the settings would publish a broken site,
// for example a live contract whose card metadata still points at localhost.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ipfsRecordCheck } from './lib/cardset.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// The site build also reads these files, so look in them for anything not set in the environment.
const fromFiles = {};
for (const name of ['.env', '.env.local', '.env.production', '.env.production.local']) {
  const file = join(root, 'site', name);
  if (!existsSync(file)) continue;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m) fromFiles[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const get = (name) => (process.env[name] ?? fromFiles[name] ?? '').trim();

// Any capitalization is accepted (a phone may type "Base"). The site reads it the same way (site/src/config.js).
const CHAIN_KEYS = ['base', 'baseSepolia', 'anvil'];
const rawChain = get('VITE_CHAIN') || 'base';
const chain = CHAIN_KEYS.find((k) => k.toLowerCase() === rawChain.toLowerCase()) || rawChain;
const address = get('VITE_CONTRACT_ADDRESS');
const siteUrl = (process.env.SITE_URL || '').trim();
const problems = [];

if (!['base', 'baseSepolia', 'anvil'].includes(chain)) problems.push(`VITE_CHAIN is "${chain}". It must be base, baseSepolia or anvil.`);
if (address && !/^0x[0-9a-fA-F]{40}$/.test(address)) problems.push(`VITE_CONTRACT_ADDRESS is "${address}". That is not a contract address.`);
if (siteUrl && !/^https?:\/\/[^/]+$/.test(siteUrl.replace(/\/+$/, ''))) problems.push(`SITE_URL is "${siteUrl}". It must look like https://example.com with no path.`);
if (address && chain !== 'anvil' && !/^https:\/\//.test(siteUrl)) {
  problems.push('VITE_CONTRACT_ADDRESS is set but SITE_URL is not an https address. The card metadata would point at the wrong place. Set SITE_URL to the public site address, such as https://example.com.');
}

// The owner page can only create a machine on a local test chain in the e2e test build.
if (get('VITE_DEPLOY_ALLOW_ANVIL')) problems.push('VITE_DEPLOY_ALLOW_ANVIL is for the automated tests only. Remove it.');
// The rehearsal on a local copy of Base (npm run rehearse) and the tests only.
if (get('VITE_REHEARSAL_RPC_URL')) problems.push('VITE_REHEARSAL_RPC_URL is for the rehearsal on a local copy of Base only. Remove it.');
for (const name of ['SPLATZ_IPFS_FILE', 'SPLATZ_ASSETS_DIR']) {
  if ((process.env[name] || '').trim()) problems.push(`${name} is for the automated tests and the rehearsal only. Remove it.`);
}

// The wallet the owner page expects to own the machine. Empty means the default in site/src/create-checks.js.
const owner = get('VITE_OWNER_ADDRESS');
if (owner) {
  // The same rule the owner page uses, typo check included. viem comes from the site's own install.
  const { expectedOwnerFrom } = await import('../site/src/create-checks.js');
  if (!expectedOwnerFrom(owner)) problems.push(`VITE_OWNER_ADDRESS is "${owner}". That is not a wallet address, or it has a typo in it.`);
}

// assets/ipfs.json, when it is there, must describe exactly the card files this build fingerprints: both folders
// uploaded, every picture and card file the one that was uploaded, every card pointing at the images folder and
// one fingerprint everywhere. The owner page writes that fingerprint for good, so a mismatch stops the build.
// --assets-dir <dir> checks another copy of assets/ (the tests use it). It is a command line switch only.
const assetsArg = process.argv.indexOf('--assets-dir');
const assetsDir = assetsArg > 0 ? process.argv[assetsArg + 1] : join(root, 'assets');
const ipfsRecord = ipfsRecordCheck({ assetsDir });
for (const p of ipfsRecord.problems) problems.push(p);

const fiftyCents = get('VITE_FIFTY_CENT_PRICE_ETH');
if (fiftyCents && !(/^\d*\.?\d+$/.test(fiftyCents) && Number(fiftyCents) > 0)) {
  problems.push(`VITE_FIFTY_CENT_PRICE_ETH is "${fiftyCents}". It must be an amount in ETH, such as 0.0004.`);
}

if (problems.length) {
  console.error(`Build stopped:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log(`Building Street Splatz. Network: ${chain}. Contract: ${address || 'none (preview mode)'}. Expected owner: ${owner || 'the default'}. Card files: ${ipfsRecord.exists ? `ipfs://${ipfsRecord.embed.metadataCid}/ (fingerprint ${ipfsRecord.embed.provenance})` : 'not on IPFS yet (assets/ipfs.json missing, the owner page will not create a machine on Base)'}. Site address: ${siteUrl || 'not set (metadata will point at http://localhost:5173)'}.`);
