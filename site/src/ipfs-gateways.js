// The public IPFS gateways the owner page, npm run ipfs:verify and npm run rehearse try, in this order. Plain data
// with no imports, so the Node scripts can read it too. Each one was checked to serve a CID folder by path
// (/ipfs/<cid>/<name>) with Access-Control-Allow-Origin: * so the owner page can read it from the browser.
// Several of the big public ones rate limit busy callers (HTTP 429), so none of the checks may depend on any one
// of them: one gateway giving exactly the bytes recorded at upload proves a file is published and right.
// w3s.link and nftstorage.link redirect to dweb.link and ipfs.io; 4everland.io redirects to a subdomain gateway.
export const IPFS_GATEWAYS = [
  'https://gateway.pinata.cloud/ipfs/',
  'https://ipfs.filebase.io/ipfs/',
  'https://ipfs.io/ipfs/',
  'https://dweb.link/ipfs/',
  'https://w3s.link/ipfs/',
  'https://4everland.io/ipfs/',
  'https://nftstorage.link/ipfs/',
];
// A file counts as published when at least this many gateways give exactly the recorded bytes.
export const MIN_MATCHING_GATEWAYS = 1;
// The checks stop asking more gateways once this many matched. A second match is nice to have, never required.
export const WANT_MATCHING_GATEWAYS = 2;
// Matches a request to any of the gateways above (the tests and the rehearsal route these).
export const IPFS_GATEWAY_ROUTE = new RegExp(`^https://(${IPFS_GATEWAYS.map((g) => new URL(g).host.replace(/\./g, '\\.')).join('|')})/ipfs/`);
