// Build time settings. See .env.example.
import { getAddress, isAddress, parseEther } from 'viem';
import { expectedOwnerFrom } from './create-checks.js';

const CHAINS = {
  base: {
    id: 8453, label: 'Base', rpc: 'https://mainnet.base.org', explorer: 'https://basescan.org',
    explorerName: 'Basescan', blockscout: 'https://base.blockscout.com',
  },
  baseSepolia: {
    id: 84532, label: 'Base Sepolia', rpc: 'https://sepolia.base.org', explorer: 'https://sepolia.basescan.org',
    explorerName: 'Basescan', blockscout: 'https://base-sepolia.blockscout.com',
  },
  anvil: { id: 31337, label: 'Anvil', rpc: 'http://127.0.0.1:8545', explorer: '', explorerName: '' },
};

const env = import.meta.env;

// Rehearsal builds only (scripts/rehearse.mjs): Base, but read and written through a local fork of Base.
// The real build refuses the setting in scripts/check-build-env.mjs, so a launch build never has it.
/* global __BUILD_REHEARSAL_RPC__ */
export const rehearsalRpc = typeof __BUILD_REHEARSAL_RPC__ === 'string' ? __BUILD_REHEARSAL_RPC__ : '';
if (rehearsalRpc) CHAINS.base.rpc = rehearsalRpc;
// Any capitalization, and stray spaces, are accepted (scripts/check-build-env.mjs refuses anything else).
const key = Object.keys(CHAINS).find((k) => k.toLowerCase() === String(env.VITE_CHAIN || '').trim().toLowerCase()) || 'base';
const rawAddress = (env.VITE_CONTRACT_ADDRESS || '').trim();
const validAddress = isAddress(rawAddress, { strict: false });
if (rawAddress && !validAddress) {
  console.warn('VITE_CONTRACT_ADDRESS is not a valid address. Running in preview mode.');
}

export const chains = CHAINS;
export const chainKey = key;
export const chainInfo = CHAINS[key];
export const contractAddress = validAddress ? getAddress(rawAddress) : null;
export const preview = !contractAddress;
export const rpcOverride = (env.VITE_RPC_URL || '').trim() || null;

// The page says "about 50 cents" next to the price only while the price on chain equals this amount.
// At any other price the dollar note is left out, so the page never states a dollar figure that is wrong.
let fiftyCents = null;
try { fiftyCents = parseEther((env.VITE_FIFTY_CENT_PRICE_ETH || '0.0004').trim()); } catch {
  console.warn('VITE_FIFTY_CENT_PRICE_ETH is not an ETH amount. The dollar note is switched off.');
}
export const fiftyCentPriceWei = fiftyCents && fiftyCents > 0n ? fiftyCents : null;

// A viem chain object for one of the networks above.
export const viemChain = (info) => ({
  id: info.id,
  name: info.label,
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [info.rpc] } },
  blockExplorers: info.explorer
    ? { default: { name: info.explorerName, url: info.explorer } }
    : undefined,
});
export const chain = viemChain(chainInfo);

// The site address and card fingerprint this page was built with. The owner page uses them to fill in
// the "Create the machine" form. Both are fixed by vite.config.js at build time.
/* global __BUILD_SITE_URL__, __BUILD_PROVENANCE__, __BUILD_ALLOW_ANVIL__, __BUILD_IPFS__ */
export const buildSiteUrl = typeof __BUILD_SITE_URL__ === 'string' ? __BUILD_SITE_URL__ : '';
export const buildProvenance = typeof __BUILD_PROVENANCE__ === 'string' ? __BUILD_PROVENANCE__ : '';
// The IPFS folders from assets/ipfs.json, when the card files have been uploaded: { metadataCid, imagesCid }.
export const buildIpfs = typeof __BUILD_IPFS__ === 'object' && __BUILD_IPFS__ ? __BUILD_IPFS__ : {};
// The wallet that should own the machine. VITE_OWNER_ADDRESS changes it. See create-checks.js.
export const expectedOwner = expectedOwnerFrom(env.VITE_OWNER_ADDRESS);
// Only the test build may create a machine on a local anvil chain. scripts/check-build-env.mjs refuses it elsewhere.
export const allowAnvilDeploy = typeof __BUILD_ALLOW_ANVIL__ !== 'undefined' && __BUILD_ALLOW_ANVIL__ === true && key === 'anvil';

export const txUrl = (hash) => (chainInfo.explorer ? `${chainInfo.explorer}/tx/${hash}` : null);
export const addressUrl = (addr) => (chainInfo.explorer ? `${chainInfo.explorer}/address/${addr}` : null);

// Where a collector can look at one card. OpenSea on mainnet, the explorer on testnet.
// A local anvil build shows the same links as mainnet so the rehearsal and the tests see the real page.
const likeMainnet = key === 'base' || key === 'anvil';
export function tokenLink(id) {
  if (likeMainnet) return { label: 'View on OpenSea', url: `https://opensea.io/assets/base/${contractAddress}/${id}` };
  if (key === 'baseSepolia') return { label: 'View on Basescan', url: `${chainInfo.explorer}/token/${contractAddress}?a=${id}` };
  return null;
}
export function collectionLink() {
  if (likeMainnet) return { label: 'View on OpenSea', url: `https://opensea.io/assets/base/${contractAddress}` };
  if (key === 'baseSepolia') return { label: 'View on Basescan', url: `${chainInfo.explorer}/token/${contractAddress}` };
  return null;
}
