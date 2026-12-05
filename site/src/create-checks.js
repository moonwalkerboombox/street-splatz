// The checks behind "Create the machine" on the owner page. Plain functions with no page, wallet or
// network, so the tests can run them directly. create.js uses them before the wallet is asked anything.
// Every rule in contracts/script/Deploy.s.sol is here, plus a few that catch owner mistakes early.
import { getAddress, isAddress, parseEther, zeroAddress } from 'viem';

// Same numbers as Deploy.s.sol.
export const DEFAULT_PRICE_ETH = '0.0004';
export const MIN_PRICE_WEI = 1_000_000_000_000n; // 0.000001 ETH
export const MAX_PRICE_WEI = 100_000_000_000_000_000n; // 0.1 ETH

// Addresses nobody holds a key for: 0x...0001 and other tiny numbers, 0x...dEaD, the OP Stack system
// addresses on Base (0xdeaddead...0001, 0x4200...0006 and friends) and the well known burn address.
// A real wallet address has random looking digits, so it never looks like this.
const BURN = new Set(['0xdead000000000000000042069420694206942069']);
export function isSpecialAddress(address) {
  const a = address.toLowerCase();
  if (BURN.has(a)) return true;
  return a.slice(2).replace(/dead/g, '').replace(/0/g, '').length <= 4;
}

export function checkOwner(text) {
  const t = (text || '').trim();
  if (!t) return { error: 'Enter the owner wallet address.' };
  if (!isAddress(t, { strict: false })) return { error: 'The owner address is not a wallet address. It starts with 0x, followed by 40 letters and numbers.' };
  // Mixed case carries a built in typo check. All lower or all upper case has none, so it is accepted as is.
  if (!isAddress(t, { strict: true })) return { error: 'The owner address has a typo in it. Copy it again from the wallet.' };
  const value = getAddress(t);
  if (value === zeroAddress) return { error: 'The owner address cannot be the zero address. Nobody controls it.' };
  if (isSpecialAddress(value)) return { error: 'The owner address is a special address that nobody controls. Copy your own wallet address.' };
  return { value };
}

// The wallet the owner said will own the machine. The page fills the owner field with it and warns
// when the connected wallet or the typed owner is a different one. A build can change it with VITE_OWNER_ADDRESS.
export const DEFAULT_EXPECTED_OWNER = '0x068DD4e44b30A123104bc80402011c655c90B96d';
// The expected owner for a build setting: the default when it is empty, the checksummed address when it is
// a good wallet address, null when it is not (scripts/check-build-env.mjs stops such a build).
export function expectedOwnerFrom(text) {
  const t = (text || '').trim();
  if (!t) return DEFAULT_EXPECTED_OWNER;
  return checkOwner(t).value || null;
}

// ---------- IPFS folder addresses (CIDs) ----------
// Only the two forms an upload of a folder gives: CIDv0 (Qm..., base58btc) and CIDv1 in base32 (b...),
// both for a dag-pb node (a UnixFS folder) with a sha2-256 hash. Anything else is refused.
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
function base58Decode(text) {
  let n = 0n;
  for (const ch of text) {
    const v = B58.indexOf(ch);
    if (v < 0) return null;
    n = n * 58n + BigInt(v);
  }
  const bytes = [];
  while (n > 0n) { bytes.unshift(Number(n % 256n)); n /= 256n; }
  for (const ch of text) { if (ch === '1') bytes.unshift(0); else break; }
  return bytes;
}
function base32Decode(text) {
  let bits = 0; let value = 0; const bytes = [];
  for (const ch of text) {
    const v = B32.indexOf(ch);
    if (v < 0) return null;
    value = (value << 5) | v; bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((value >> bits) & 0xff); value &= (1 << bits) - 1; }
  }
  // Leftover bits must be zero, so every CID has exactly one spelling.
  if (bits >= 5 || value !== 0) return null;
  return bytes;
}
// { version, codec } for a CID of an IPFS folder, or null.
export function parseFolderCid(text) {
  const t = text || '';
  if (/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(t)) {
    const b = base58Decode(t);
    return b && b.length === 34 && b[0] === 0x12 && b[1] === 0x20 ? { version: 0, codec: 'dag-pb' } : null;
  }
  if (/^b[a-z2-7]{58}$/.test(t)) {
    const b = base32Decode(t.slice(1));
    // version 1, dag-pb (0x70), sha2-256 (0x12), 32 bytes.
    return b && b.length === 36 && b[0] === 0x01 && b[1] === 0x70 && b[2] === 0x12 && b[3] === 0x20 ? { version: 1, codec: 'dag-pb' } : null;
  }
  return null;
}
export const isFolderCid = (text) => !!parseFolderCid(text);

const LOCAL_NAME = /^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.home\.arpa)$/i;
export function checkBaseUri(text) {
  const t = (text || '').trim();
  if (!t) return { error: 'Enter the card files address. It is ipfs:// followed by the card files folder CID and a slash, or your site address followed by /meta/.' };
  for (const ch of t) {
    const c = ch.codePointAt(0);
    if (c <= 0x20 || c >= 0x7f) return { error: 'The card files address has a space or an odd character in it.' };
  }
  if (t.startsWith('ipfs://')) return checkIpfsBaseUri(t);
  if (!t.startsWith('https://')) return { error: 'The card files address must start with https:// or ipfs://.' };
  if (!t.endsWith('/')) return { error: 'The card files address must end with a slash (/).' };
  if (t.includes('?') || t.includes('#')) return { error: 'The card files address cannot have a ? or # in it. Use your site address followed by /meta/.' };
  let url;
  try { url = new URL(t); } catch { return { error: 'The card files address is not a web address.' }; }
  if (!url.hostname || url.username || url.password || t.includes('@')) return { error: 'The card files address is not a web address.' };
  const host = url.hostname;
  // The browser turns number addresses such as 0x7f.1 into 127.0.0.1, so this sees the real form.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[')) {
    return { error: 'The card files address must use your site name, not a number address such as 127.0.0.1 or 192.168.1.2.' };
  }
  if (host.endsWith('.')) return { error: 'The card files address has a dot at the end of the site name. Remove it.' };
  if (LOCAL_NAME.test(host) || !host.includes('.')) return { error: 'The card files address points at a test computer (localhost). Use your public site address.' };
  if (url.port) return { error: 'The card files address cannot have a port number (such as :8443). Use your public site address.' };
  if (url.pathname.includes('//')) return { error: 'The card files address has two slashes in a row after the site name.' };
  return { value: t };
}

// ipfs://<folder CID>/ and nothing else: the card files sit at the top of the folder, so card 1 is
// ipfs://<CID>/1.json and the collection is ipfs://<CID>/collection.json.
function checkIpfsBaseUri(t) {
  const rest = t.slice('ipfs://'.length);
  if (!rest.endsWith('/')) return { error: 'The card files address must end with a slash (/), like ipfs://<folder CID>/.' };
  const cid = rest.slice(0, -1);
  if (!cid) return { error: 'The card files address needs the folder CID after ipfs://.' };
  if (/[/?#@:]/.test(cid)) return { error: 'The card files address must be ipfs:// followed by the folder CID and one slash, with nothing after it.' };
  if (!isFolderCid(cid)) return { error: 'The card files address does not have a valid IPFS folder CID. It starts with bafy or Qm. Copy it again.' };
  return { value: t, cid };
}
export const ipfsCidOf = (base) => (base.startsWith('ipfs://') ? base.slice('ipfs://'.length, -1) : null);

// What the card files field starts with: the uploaded IPFS folder when the build knows it, else the site.
export function defaultBaseUri({ metadataCid, siteUrl }) {
  if (metadataCid && isFolderCid(metadataCid)) return `ipfs://${metadataCid}/`;
  return siteUrl ? `${siteUrl}/meta/` : '';
}

// Things that are allowed but probably wrong. The owner sees them on the review and must tick a box.
export function baseUriWarnings(base, siteUrl, ipfs = {}) {
  const warnings = [];
  const cid = ipfsCidOf(base);
  if (cid) {
    if (!ipfs.metadataCid) {
      warnings.push(`This site was built without the IPFS record of the card files (assets/ipfs.json), so this page cannot tell whether ipfs://${cid}/ holds the card files the card fingerprint covers. The machine will point at that folder and keep that fingerprint for good.`);
    } else if (cid !== ipfs.metadataCid) {
      warnings.push(`The card files folder ${cid} is not the one this site was built with (${ipfs.metadataCid}, from assets/ipfs.json). The machine will point at that other folder for good.`);
    }
    return warnings;
  }
  const url = new URL(base);
  if (url.pathname !== '/meta/') {
    warnings.push(`The card files address ends in ${url.pathname} and not in /meta/. The card files of this site are at your site address followed by /meta/.`);
  }
  let site = null;
  try { site = siteUrl ? new URL(siteUrl).origin : null; } catch { /* no site address */ }
  if (site && url.origin !== site) {
    warnings.push(`The card files address is on ${url.origin}, but this site was built for ${site}. The machine will point at that other site for good.`);
  }
  return warnings;
}

// What stops a machine from being created on Base at all, however the boxes are ticked. On Base the machine and
// its card fingerprint are for good, so the build must carry a complete IPFS record of the card files
// (assets/ipfs.json, checked by the build), that record's fingerprint must be the one this page sends, and the
// card files address must be exactly that uploaded folder. On the test networks these are warnings instead.
export function launchBlocks({ mainnet, baseUri, ipfs = {}, provenance }) {
  if (!mainnet) return [];
  const blocks = [];
  if (!ipfs.metadataCid) {
    blocks.push('This site was built before the card files were put on IPFS (there is no assets/ipfs.json in it). On Base the machine must point at the uploaded card files and their fingerprint. Finish Step 2 of the launch guide, wait for the new deployment, then reload this page.');
    return blocks;
  }
  if (!ipfs.ready) {
    blocks.push(`This site was built with an IPFS record that does not match its card files: ${(ipfs.problems || []).join(' ') || 'the build could not check it.'} Ask the assistant to fix assets/ipfs.json and redeploy.`);
  }
  if (provenance && ipfs.provenance && provenance.toLowerCase() !== ipfs.provenance.toLowerCase()) {
    blocks.push(`The card fingerprint in this page (${provenance}) is not the one recorded for the uploaded card files (${ipfs.provenance}). Ask the assistant to rebuild the site.`);
  }
  const cid = baseUri ? ipfsCidOf(baseUri) : null;
  if (baseUri && !cid) blocks.push(`On Base the card files address must be the uploaded IPFS folder, ipfs://${ipfs.metadataCid}/. Put that in the card files address.`);
  else if (cid && cid !== ipfs.metadataCid) blocks.push(`The card files folder ${cid} is not the one this site was built with. On Base it must be ipfs://${ipfs.metadataCid}/.`);
  return blocks;
}

// One file fetched through several gateways: [{ ok, sha256 }] per gateway, compared with the sha256 recorded at
// upload when there is one. match: served the recorded bytes (or, with nothing recorded, opened at all);
// different: served other bytes, which is never all right; failed: did not answer.
export function countGateways(results, expectedSha) {
  const out = { match: 0, different: 0, failed: 0 };
  for (const r of results) {
    if (!r?.ok) out.failed++;
    else if (!expectedSha || r.sha256 === expectedSha) out.match++;
    else out.different++;
  }
  return out;
}

// The expected owner rule. Each line is a warning the owner must read and tick before anything is sent.
export function ownerWarnings({ owner, account, expected }) {
  const warnings = [];
  if (!expected) return warnings;
  if (account && account !== expected) {
    warnings.push(`The connected wallet ${account} is not the owner wallet this site expects (${expected}). Switch to that wallet in your wallet app, unless you really mean to create the machine from another wallet.`);
  }
  if (owner && owner !== expected) {
    warnings.push(`The owner ${owner} is not the owner wallet this site expects (${expected}). That other wallet would control the machine and get all the money.`);
  }
  return warnings;
}

// Public gateways the page uses to check card files on IPFS before anything is sent, in the order they are shown.
export { IPFS_GATEWAYS, IPFS_GATEWAY_ROUTE, MIN_MATCHING_GATEWAYS, WANT_MATCHING_GATEWAYS } from './ipfs-gateways.js';

// What one file's gateway counts (from countGateways) mean for the review: 'block' (nothing can be sent), 'warn'
// (a tick), 'note' (shown, nothing to do) or 'ok'.
// verified: the build knows the sha256 recorded at upload, so a match is exactly the uploaded bytes. Then one
// matching gateway proves the file is published and right; none stops it on Base (a warning elsewhere), and a
// second match is only nice to have, so one match is a note. Any gateway serving different bytes blocks, anywhere.
// Not verified (no IPFS record in the build, test networks only): an answer only shows the file opens, so fewer
// than two is a warning, and none at all stops it on Base.
export function gatewayFinding(count, { verified, mainnet }) {
  if (count.different) return 'block';
  if (verified) {
    if (count.match < 1) return mainnet ? 'block' : 'warn';
    return count.match < 2 ? 'note' : 'ok';
  }
  if (count.match < 1 && mainnet) return 'block';
  return count.match < 2 ? 'warn' : 'ok';
}
// The image line of an IPFS card file: ipfs://<folder CID>/001.png for card 1.
export function cardImageCid(image, id) {
  const m = typeof image === 'string' && image.match(/^ipfs:\/\/([^/]+)\/(\d{3})\.png$/);
  return m && Number(m[2]) === id && isFolderCid(m[1]) ? m[1] : null;
}

export function checkPrice(text) {
  const t = (text || '').trim();
  const bad = { error: 'Enter the price in ETH, such as 0.0004.' };
  // Plain decimal only: no commas, signs, spaces or "e" notation, and no more than 18 decimal places.
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(t)) return bad;
  if ((t.split('.')[1] || '').length > 18) return { error: 'The price has too many decimal places. ETH has at most 18.' };
  let wei;
  try { wei = parseEther(t); } catch { return bad; }
  if (wei === 0n) return { error: 'The price cannot be zero.' };
  if (wei < MIN_PRICE_WEI || wei > MAX_PRICE_WEI) {
    return { error: 'The price must be from 0.000001 ETH to 0.1 ETH. You can change it later on this page.' };
  }
  return { value: wei };
}

export function checkProvenance(hex) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex || '')) return { error: 'This page was built without the card fingerprint. Build and deploy the site again, then reload this page.' };
  if (/^0x0{64}$/.test(hex)) return { error: 'The card fingerprint is zero. Build and deploy the site again.' };
  return { value: hex.toLowerCase() };
}

// What is wrong with the site address the page was built with, if anything. Without a public https
// address the card files field cannot be filled in, and the card files themselves point at the wrong place.
export function siteUrlProblem(siteUrl) {
  if (!siteUrl) return 'This site was built without its public address (SITE_URL).';
  let url;
  try { url = new URL(siteUrl); } catch { return `This site was built with the address ${siteUrl}, which is not a web address.`; }
  if (url.protocol !== 'https:' || checkBaseUri(`${url.origin}/meta/`).error) return `This site was built with the address ${siteUrl}, which is not a public https address.`;
  return null;
}

// Whether the owner page offers the panel. Once the site runs on a Base mainnet machine it never does:
// a second machine there would only invite pointing the live site at an empty one.
export function panelMode({ chainKey, contractAddress, query = '' }) {
  if (contractAddress && chainKey === 'base') return 'off';
  if (!contractAddress) return 'shown';
  return new URLSearchParams(query).has('create') ? 'shown' : 'button';
}
