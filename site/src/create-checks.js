// The checks behind "Create the machine" on the owner page. Plain functions with no page, wallet or
// network, so the tests can run them directly. create.js uses them before the wallet is asked anything.
// Every rule in contracts/script/Deploy.s.sol is here, plus a few that catch owner mistakes early.
import { getAddress, isAddress, parseEther, zeroAddress } from 'viem';

// Same numbers as Deploy.s.sol.
export const DEFAULT_PRICE_ETH = '0.0003';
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

const LOCAL_NAME = /^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.home\.arpa)$/i;
export function checkBaseUri(text) {
  const t = (text || '').trim();
  if (!t) return { error: 'Enter the card files address. It is your site address followed by /meta/.' };
  for (const ch of t) {
    const c = ch.codePointAt(0);
    if (c <= 0x20 || c >= 0x7f) return { error: 'The card files address has a space or an odd character in it.' };
  }
  if (!t.startsWith('https://')) return { error: 'The card files address must start with https://.' };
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

// Things that are allowed but probably wrong. The owner sees them on the review and must tick a box.
export function baseUriWarnings(base, siteUrl) {
  const warnings = [];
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

export function checkPrice(text) {
  const t = (text || '').trim();
  const bad = { error: 'Enter the price in ETH, such as 0.0003.' };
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
