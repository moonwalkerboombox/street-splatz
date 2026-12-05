// The "Create the machine" checks on their own, with no page, wallet or chain.
import { test, expect } from '@playwright/test';
import { getAddress, keccak256, toHex } from 'viem';
import { CID } from 'multiformats/cid';
import { sha256 } from 'multiformats/hashes/sha2';
import {
  DEFAULT_EXPECTED_OWNER, baseUriWarnings, cardImageCid, checkBaseUri, checkOwner, countGateways, defaultBaseUri, gatewayFinding, IPFS_GATEWAYS, IPFS_GATEWAY_ROUTE, expectedOwnerFrom,
  ipfsCidOf, isFolderCid, isSpecialAddress, launchBlocks, ownerWarnings, panelMode, parseFolderCid, siteUrlProblem,
} from '../src/create-checks.js';

test('c. special addresses are refused and ordinary ones are not', () => {
  for (const a of ['0x0000000000000000000000000000000000000001', '0x000000000000000000000000000000000000dEaD',
    '0x4200000000000000000000000000000000000006', '0xDeaDDEaDDeAdDeAdDEAdDEaddeAddEAdDEAd0001',
    '0xdEAD000000000000000042069420694206942069', '0x000000000000000000000000000000000000FFFF']) {
    expect(isSpecialAddress(a), a).toBe(true);
    expect(checkOwner(a).error, a).toBeTruthy();
  }
  // A thousand made up addresses: none of them is ever taken for a special one.
  for (let i = 0; i < 1000; i++) {
    const a = getAddress(`0x${keccak256(toHex(i)).slice(-40)}`);
    expect(isSpecialAddress(a), a).toBe(false);
  }
  expect(checkOwner('0x70997970C51812dc3A010C7d01b50e0d17dc79C8').value).toBe('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
});

test('c. card files addresses', () => {
  // Also an IPFS folder, written ipfs://<CID>/ with nothing after the slash.
  expect(checkBaseUri('ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/')).toEqual({
    value: 'ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/', cid: 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi',
  });
  for (const bad of ['ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi', 'ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/meta/',
    'ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/1.json', 'ipfs:///', 'ipfs://', 'ipfs://not-a-cid/', 'ipfs:// bafy/',
    'ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/#', 'ipns://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/']) {
    expect(checkBaseUri(bad).error, bad).toBeTruthy();
  }
  for (const good of ['https://splatz.example/meta/', 'https://street-splatz.someone.workers.dev/meta/', 'https://www.splatz.example/meta/']) {
    expect(checkBaseUri(good).value, good).toBe(good);
  }
  for (const bad of ['https://localhost./meta/', 'https://foo.localhost./meta/', 'https://10.0.0.5/meta/', 'https://192.168.1.2/meta/',
    'https://[fe80::1]/meta/', 'https://2130706433/meta/', 'https://splatz.example/meta/?x=/', 'https://splatz.example/meta/#/',
    'https://splatz.example:8443/meta/', 'https://splatz.example//meta/', 'https://printer.local/meta/', 'https://nas.home.arpa/meta/']) {
    expect(checkBaseUri(bad).error, bad).toBeTruthy();
  }
  expect(baseUriWarnings('https://splatz.example/meta/', 'https://splatz.example')).toEqual([]);
  expect(baseUriWarnings('https://splatz.example/', 'https://splatz.example')).toHaveLength(1);
  expect(baseUriWarnings('https://other.example/meta/', 'https://splatz.example')).toHaveLength(1);
});

test('c. the site address the page was built with', () => {
  expect(siteUrlProblem('https://splatz.example')).toBeNull();
  for (const bad of ['', 'http://localhost:5173', 'http://splatz.example', 'https://127.0.0.1:4610']) expect(siteUrlProblem(bad), bad).toBeTruthy();
});

test('c. where the panel is offered', () => {
  const machine = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
  expect(panelMode({ chainKey: 'base', contractAddress: null })).toBe('shown');
  expect(panelMode({ chainKey: 'baseSepolia', contractAddress: machine })).toBe('button');
  expect(panelMode({ chainKey: 'baseSepolia', contractAddress: machine, query: '?create' })).toBe('shown');
  expect(panelMode({ chainKey: 'base', contractAddress: machine })).toBe('off');
  expect(panelMode({ chainKey: 'base', contractAddress: machine, query: '?create' })).toBe('off');
});

test('c. IPFS folder CIDs are checked strictly', async () => {
  // Real CIDs for 100 made up folders, in both forms a folder upload gives: all accepted.
  for (let i = 0; i < 100; i++) {
    const hash = await sha256.digest(new TextEncoder().encode(`folder ${i}`));
    const v1 = CID.create(1, 0x70, hash).toString();
    const v0 = CID.create(0, 0x70, hash).toString();
    expect(parseFolderCid(v1), v1).toEqual({ version: 1, codec: 'dag-pb' });
    expect(parseFolderCid(v0), v0).toEqual({ version: 0, codec: 'dag-pb' });
    // A single file (raw codec) is not a folder.
    expect(isFolderCid(CID.create(1, 0x55, hash).toString())).toBe(false);
    // Upper case base32 and base58 v1 spellings exist, but an upload never gives them, so they are refused.
    expect(isFolderCid(v1.toUpperCase())).toBe(false);
    expect(isFolderCid(CID.create(1, 0x70, hash).toString((await import('multiformats/bases/base58')).base58btc))).toBe(false);
    // One character changed: a different length, a bad prefix or bits after the end.
    expect(isFolderCid(v1.slice(0, -1))).toBe(false);
    expect(isFolderCid(`${v1}a`)).toBe(false);
    expect(isFolderCid(v0.slice(0, -1))).toBe(false);
    expect(isFolderCid(`x${v1.slice(1)}`)).toBe(false);
  }
  // The last base32 letter carries 2 bits after the hash. A spelling with those bits set is not the real one.
  const real = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi';
  expect(isFolderCid(real)).toBe(true);
  expect(isFolderCid(`${real.slice(0, -1)}j`)).toBe(false);
  expect(isFolderCid('QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG')).toBe(true);
  for (const bad of ['', 'Qm', 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbd0', 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdl',
    'bafy', 'zdj7WWeQ43G6JJvLWQWZpyHuAMq6uYWRjkBXFad11vE2LHhQ7', `${real} `]) {
    expect(isFolderCid(bad), bad).toBe(false);
  }
  expect(ipfsCidOf(`ipfs://${real}/`)).toBe(real);
  expect(ipfsCidOf('https://splatz.example/meta/')).toBeNull();
});

test('c. the card files field starts with the uploaded IPFS folder, else the site', () => {
  const cid = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi';
  expect(defaultBaseUri({ metadataCid: cid, siteUrl: 'https://street-splatz.pages.dev' })).toBe(`ipfs://${cid}/`);
  expect(defaultBaseUri({ metadataCid: '', siteUrl: 'https://street-splatz.pages.dev' })).toBe('https://street-splatz.pages.dev/meta/');
  expect(defaultBaseUri({ metadataCid: 'REPLACE_CID', siteUrl: 'https://street-splatz.pages.dev' })).toBe('https://street-splatz.pages.dev/meta/');
  expect(defaultBaseUri({ metadataCid: '', siteUrl: '' })).toBe('');
  // A different folder from the one the site was built with is allowed, with a warning.
  expect(baseUriWarnings(`ipfs://${cid}/`, 'https://street-splatz.pages.dev', { metadataCid: cid })).toEqual([]);
  // With no IPFS record in the build, nothing ties the folder to the fingerprint: always a warning.
  expect(baseUriWarnings(`ipfs://${cid}/`, 'https://street-splatz.pages.dev', {})).toEqual([expect.stringContaining('built without the IPFS record of the card files')]);
  expect(baseUriWarnings(`ipfs://${cid}/`, '', { metadataCid: 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG' })).toHaveLength(1);
  // Card 1's picture must be ipfs://<folder>/001.png.
  expect(cardImageCid(`ipfs://${cid}/001.png`, 1)).toBe(cid);
  for (const bad of [`ipfs://${cid}/002.png`, `ipfs://${cid}/1.png`, `https://ipfs.io/ipfs/${cid}/001.png`, `ipfs://${cid}/img/001.png`, 'ipfs://REPLACE_CID/001.png', null]) {
    expect(cardImageCid(bad, 1), String(bad)).toBeNull();
  }
});

test('c. the expected owner', () => {
  expect(DEFAULT_EXPECTED_OWNER).toBe('0x068DD4e44b30A123104bc80402011c655c90B96d');
  expect(checkOwner(DEFAULT_EXPECTED_OWNER).value).toBe(DEFAULT_EXPECTED_OWNER);
  expect(expectedOwnerFrom('')).toBe(DEFAULT_EXPECTED_OWNER);
  expect(expectedOwnerFrom(undefined)).toBe(DEFAULT_EXPECTED_OWNER);
  expect(expectedOwnerFrom(' 0x70997970c51812dc3a010c7d01b50e0d17dc79c8 ')).toBe('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
  for (const bad of ['0x1234', '0x068dd4e44b30a123104bc80402011c655c90B96d', '0x0000000000000000000000000000000000000000']) expect(expectedOwnerFrom(bad), bad).toBeNull();
  const other = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
  const exp = DEFAULT_EXPECTED_OWNER;
  expect(ownerWarnings({ owner: exp, account: exp, expected: exp })).toEqual([]);
  expect(ownerWarnings({ owner: exp, account: null, expected: exp })).toEqual([]);
  expect(ownerWarnings({ owner: exp, account: other, expected: exp })).toEqual([expect.stringContaining(`The connected wallet ${other} is not the owner wallet this site expects (${exp})`)]);
  expect(ownerWarnings({ owner: other, account: exp, expected: exp })).toEqual([expect.stringContaining(`The owner ${other} is not the owner wallet this site expects`)]);
  expect(ownerWarnings({ owner: other, account: other, expected: exp })).toHaveLength(2);
  expect(ownerWarnings({ owner: other, account: other, expected: null })).toEqual([]);
});

test('c. what stops a machine on Base whatever is ticked', () => {
  const meta = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi';
  const prov = `0x${'ab'.repeat(32)}`;
  const ready = { metadataCid: meta, imagesCid: 'bafybeicsof25lrr2433nnwzqdvdn3wn5mifrhjc3exmejpugmrxkd2ff3e', provenance: prov, ready: true, problems: [] };
  const base = `ipfs://${meta}/`;
  // Test networks: never a block.
  expect(launchBlocks({ mainnet: false, baseUri: 'https://splatz.example/meta/', ipfs: {}, provenance: prov })).toEqual([]);
  // Base with the uploaded folder, a ready record and the same fingerprint: nothing.
  expect(launchBlocks({ mainnet: true, baseUri: base, ipfs: ready, provenance: prov })).toEqual([]);
  expect(launchBlocks({ mainnet: true, baseUri: base, ipfs: ready, provenance: prov.toUpperCase().replace('0X', '0x') })).toEqual([]);
  // No record in the build (the card files still say REPLACE_CID): blocked, whatever the address.
  for (const b of [base, 'https://street-splatz.pages.dev/meta/']) {
    expect(launchBlocks({ mainnet: true, baseUri: b, ipfs: {}, provenance: prov })).toEqual([expect.stringContaining('built before the card files were put on IPFS')]);
  }
  // A record the build found wrong, a different fingerprint, another folder, a web address: each blocks.
  expect(launchBlocks({ mainnet: true, baseUri: base, ipfs: { ...ready, ready: false, problems: ['assets/metadata: 100 card file(s) do not point at the images folder.'] }, provenance: prov }))
    .toEqual([expect.stringContaining('do not point at the images folder')]);
  expect(launchBlocks({ mainnet: true, baseUri: base, ipfs: ready, provenance: `0x${'cd'.repeat(32)}` })).toEqual([expect.stringContaining('is not the one recorded for the uploaded card files')]);
  expect(launchBlocks({ mainnet: true, baseUri: 'ipfs://QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG/', ipfs: ready, provenance: prov })).toEqual([expect.stringContaining(`On Base it must be ipfs://${meta}/`)]);
  expect(launchBlocks({ mainnet: true, baseUri: 'https://street-splatz.pages.dev/meta/', ipfs: ready, provenance: prov })).toEqual([expect.stringContaining('must be the uploaded IPFS folder')]);
});

test('c. gateway copies are counted against the uploaded sha256', () => {
  const want = 'a'.repeat(64);
  expect(countGateways([{ ok: true, sha256: want }, { ok: true, sha256: want }, { ok: false }], want)).toEqual({ match: 2, different: 0, failed: 1 });
  expect(countGateways([{ ok: true, sha256: want }, { ok: true, sha256: 'b'.repeat(64) }, { ok: true, sha256: null }], want)).toEqual({ match: 1, different: 2, failed: 0 });
  // Nothing recorded: any copy that opened counts.
  expect(countGateways([{ ok: true, sha256: 'x' }, { ok: false }], '')).toEqual({ match: 1, different: 0, failed: 1 });
});

test('c. one gateway with the uploaded bytes is enough, a second is a nice to have, and different bytes always block', () => {
  const c = (match, different = 0, failed = 0) => ({ match, different, failed });
  for (const mainnet of [true, false]) {
    const verified = { verified: true, mainnet };
    // Regression: two matching gateways used to be required. One gateway with the recorded sha256 proves the file.
    expect(gatewayFinding(c(1, 0, 6), verified)).toBe('note');
    expect(gatewayFinding(c(2, 0, 5), verified)).toBe('ok');
    expect(gatewayFinding(c(7), verified)).toBe('ok');
    expect(gatewayFinding(c(0, 0, 7), verified)).toBe(mainnet ? 'block' : 'warn');
    // Different bytes from any gateway block, however many others match, on every network.
    expect(gatewayFinding(c(6, 1), verified)).toBe('block');
    expect(gatewayFinding(c(1, 1), { verified: false, mainnet })).toBe('block');
    // Without the record nothing can be checked byte for byte: fewer than two answers needs a tick.
    expect(gatewayFinding(c(1, 0, 6), { verified: false, mainnet })).toBe('warn');
    expect(gatewayFinding(c(2, 0, 5), { verified: false, mainnet })).toBe('ok');
  }
  expect(gatewayFinding(c(0, 0, 7), { verified: false, mainnet: true })).toBe('block');
  expect(gatewayFinding(c(0, 0, 7), { verified: false, mainnet: false })).toBe('warn');
});

test('c. the gateways are tried in a fixed order and every one of them is routed by the tests', () => {
  expect(IPFS_GATEWAYS[0]).toBe('https://gateway.pinata.cloud/ipfs/');
  expect(IPFS_GATEWAYS.length).toBeGreaterThanOrEqual(6);
  for (const g of IPFS_GATEWAYS) {
    expect(g).toMatch(/^https:\/\/[a-z0-9.-]+\/ipfs\/$/);
    expect(IPFS_GATEWAY_ROUTE.test(`${g}bafy/1.json`)).toBe(true);
  }
  expect(IPFS_GATEWAY_ROUTE.test('https://evil.example/ipfs/bafy/1.json')).toBe(false);
  expect(IPFS_GATEWAY_ROUTE.test('https://ipfs.io.evil.example/ipfs/bafy/1.json')).toBe(false);
});

test('c. wrangler.jsonc can never become the Pages project settings or replace the site', async () => {
  const { readFileSync } = await import('node:fs');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const file = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'wrangler.jsonc');
  const config = JSON.parse(readFileSync(file, 'utf8').split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n'));
  // Pages reads a Wrangler file only when it has pages_build_output_dir. Without it, Pages keeps the dashboard settings.
  expect(config.pages_build_output_dir).toBeUndefined();
  // A stray "wrangler deploy" makes a separate Worker, never one named like the Pages project.
  expect(config.name).not.toBe('street-splatz');
  expect(config.assets.directory).toBe('./site/dist');
});
