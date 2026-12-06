// npm run rehearse [-- --fork-url https://mainnet.base.org] [--keep-open]
//
// The whole launch, on a private copy of Base, with no real money:
//  1. Starts anvil forking Base mainnet (chain id 8453) on this computer.
//  2. Builds the site the way the launch build is made (VITE_CHAIN=base, SITE_URL=https://street-splatz.pages.dev,
//     no contract yet), except that it reads and writes through the fork. That switch (VITE_REHEARSAL_RPC_URL) is
//     refused by the real build, and this script checks that it is.
//  3. Lets the fork act as the owner wallet 0x068D... (anvil impersonation) and gives it test ETH there.
//  4. Drives the real pages in Chromium with the test wallet from site/e2e/mock-wallet.mjs:
//     creates the machine on the owner page with the ipfs base URI and requires a review with nothing to tick,
//     checks the read back, rebuilds the site with the new address (as Cloudflare would), opens the sale,
//     pulls three cards on the main page as a buyer, checks the counter, The Peel, tokenURI and contractURI,
//     withdraws, checks the owner got exactly 3 x the price, closes the sale and checks a pull is refused.
//
// The card files, two ways:
//  - REAL IPFS, once assets/ipfs.json exists: the real build check must accept it, the page checks the real public
//    gateways (fetched by Node, through the proxy when there is one, and handed to the page with the gateways' own
//    CORS headers), and tokenURI, contractURI and the card pictures are fetched through the gateways in order and
//    compared by sha256 with the files here. One gateway with exactly those bytes is a pass (the count is printed);
//    any gateway with different bytes is a FAIL. A gateway that answers 429 is left alone for as long as it asks.
//  - SIMULATED IPFS, before that: the whole upload result is made in site/.rehearsal/ipfs-assets with the real
//    CIDs worked out here (kubo settings), the card files pointed at the pictures folder as ipfs:prepare does, the new
//    fingerprint, and assets/ipfs.json written the way the upload writes it. Local gateways serve those exact files.
//    Nothing in assets/ changes.
// Not covered by any rehearsal: the Coinbase Wallet extension itself (a test wallet stands in), Blockscout's form,
// and real Base fees (an estimate at the fork block's real base fee is printed).
// Prints a PASS or FAIL report. Nothing is sent to the real Base network.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const site = join(repo, 'site');
const contracts = join(repo, 'contracts');
const requireSite = createRequire(join(site, 'package.json'));
const viem = await import(requireSite.resolve('viem'));
const { chromium } = requireSite('@playwright/test');
const { abi } = await import(join(site, 'src', 'abi.js'));
const { installMockWallet } = await import(join(site, 'e2e', 'mock-wallet.mjs'));
const { serve } = await import(join(site, 'e2e', 'static-server.mjs'));
const { DEFAULT_EXPECTED_OWNER } = await import(join(site, 'src', 'create-checks.js'));
const { IPFS_GATEWAYS, IPFS_GATEWAY_ROUTE, MIN_MATCHING_GATEWAYS, WANT_MATCHING_GATEWAYS } = await import(join(site, 'src', 'ipfs-gateways.js'));
const { folderCid, parseArgs, readContents, sha256, useProxyFromEnv } = await import('./ipfs/lib.mjs');
const { ipfsRecordCheck } = await import('./lib/cardset.mjs');
const { writeIpfsFixture, fixtureFile } = await import('./lib/ipfs-fixture.mjs');
const { startFakePinata } = await import('./ipfs/fake-pinata.mjs');
// The compiler string the done screen gives for Blockscout (create.js imports browser-only modules, so it is read as text).
const COMPILER = readFileSync(join(site, 'src', 'create.js'), 'utf8').match(/export const COMPILER = '([^']+)'/)?.[1];

const REAL_IPFS = existsSync(join(repo, 'assets', 'ipfs.json'));
// Real gateways are only reached through the proxy when there is one.
if (REAL_IPFS) useProxyFromEnv();
const args = parseArgs();
const FORK_URL = args['fork-url'] || 'https://mainnet.base.org';
const ANVIL_PORT = Number(process.env.REHEARSE_ANVIL_PORT || 8547);
const RPC = `http://127.0.0.1:${ANVIL_PORT}`;
const CREATE_PORT = Number(process.env.REHEARSE_CREATE_PORT || 4620);
const LIVE_PORT = Number(process.env.REHEARSE_LIVE_PORT || 4621);
const SITE_URL = 'https://street-splatz.pages.dev';
const OWNER = viem.getAddress(process.env.VITE_OWNER_ADDRESS || DEFAULT_EXPECTED_OWNER);
const PRICE = viem.parseEther('0.0004');
const CHAIN_ID = 8453;
const out = join(site, '.rehearsal');

// ---------- report ----------
const steps = [];
const notes = [];
function check(name, ok, detail = '') {
  steps.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) throw Object.assign(new Error(`failed: ${name}`), { reported: true });
}
const note = (text) => { notes.push(text); console.log(`NOTE  ${text}`); };

// ---------- chain ----------
let id = 1;
async function rpc(method, params = []) {
  const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }) });
  const json = await res.json();
  if (json.error) throw Object.assign(new Error(`${method}: ${json.error.message}`), { data: json.error.data });
  return json.result;
}
const base8453 = { id: CHAIN_ID, name: 'Base (local fork)', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const client = viem.createPublicClient({ chain: base8453, transport: viem.http(RPC) });
const balance = (address) => client.getBalance({ address });
const readAt = (address, functionName, fnArgs = []) => client.readContract({ address, abi, functionName, args: fnArgs });

async function startAnvil() {
  const env = { ...process.env };
  delete env.TARGET_TOOL;
  const anvil = spawn(process.execPath, [join(contracts, 'node_modules', '@foundry-rs', 'anvil', 'bin.mjs'),
    '--fork-url', FORK_URL, '--chain-id', String(CHAIN_ID), '--port', String(ANVIL_PORT), '--silent', '--fork-retry-backoff', '1000', '--retries', '10'],
  { env, stdio: ['ignore', 'inherit', 'inherit'] });
  for (let i = 0; i < 120; i++) {
    try { if (Number(await rpc('eth_chainId')) === CHAIN_ID) return anvil; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  anvil.kill();
  throw new Error(`anvil did not start forking ${FORK_URL}`);
}

// ---------- build ----------
function launchEnv(extra) {
  // The production variables the owner sets in Cloudflare, and nothing from this shell that could change the build.
  const env = { ...process.env, SITE_URL, VITE_CHAIN: 'base', VITE_CONTRACT_ADDRESS: '', VITE_RPC_URL: '', VITE_SITE_URL: '', VITE_DEPLOY_ALLOW_ANVIL: '', VITE_FIFTY_CENT_PRICE_ETH: '', ...extra };
  delete env.SPLATZ_IPFS_FILE;
  delete env.VITE_REHEARSAL_RPC_URL;
  return env;
}
function buildCheck(extra) {
  try {
    execFileSync(process.execPath, [join(repo, 'scripts', 'check-build-env.mjs')], { cwd: repo, env: { ...launchEnv(extra), ...extra }, stdio: 'pipe' });
    return { ok: true };
  } catch (err) { return { ok: false, text: String(err.stderr || err.stdout || err.message) }; }
}
// The card set the builds read: the repo's own (real IPFS) or the simulated upload result.
let ipfsBuildEnv = {};
function buildSite(dir, contractAddress) {
  execFileSync(process.execPath, [join(site, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dir, '--emptyOutDir', '--logLevel', 'warn'], {
    cwd: site, stdio: 'inherit', env: { ...launchEnv({ VITE_CONTRACT_ADDRESS: contractAddress }), VITE_REHEARSAL_RPC_URL: RPC, ...ipfsBuildEnv },
  });
}
function buildCheckArgs(argv) {
  try {
    execFileSync(process.execPath, [join(repo, 'scripts', 'check-build-env.mjs'), ...argv], { cwd: repo, env: launchEnv({}), stdio: 'pipe' });
    return { ok: true };
  } catch (err) { return { ok: false, text: String(err.stderr || err.stdout || err.message) }; }
}

// ---------- the card files on IPFS ----------
const GATEWAY_ROUTE = IPFS_GATEWAY_ROUTE;
const REAL_GATEWAYS = IPFS_GATEWAYS;
// Gateways that answered 429 are not asked again until their Retry-After (at most 15 minutes) has passed.
const cooling = new Map(); // host -> { until, acao }
const coolingFor = (host) => { const c = cooling.get(host); return c && c.until > Date.now() ? c : null; };
function noteBusy(host, res) {
  const after = Number(res.headers.get('retry-after'));
  cooling.set(host, { until: Date.now() + Math.min(after > 0 ? after : 60, 900) * 1000, acao: res.headers.get('access-control-allow-origin') });
}
let ipfs = null; // { mode, baseUri, record, provenance, metadataDir, pngDir, imagesCid, metadataCid, fixture?, gateways, servers }

async function prepareIpfs() {
  if (REAL_IPFS) {
    const record = JSON.parse(readFileSync(join(repo, 'assets', 'ipfs.json'), 'utf8'));
    return {
      mode: 'REAL IPFS', record, provenance: record.provenance, baseUri: `ipfs://${record.metadata?.cid}/`,
      imagesCid: record.images?.cid, metadataCid: record.metadata?.cid,
      metadataDir: join(repo, 'assets', 'ipfs-metadata'), pngDir: join(repo, 'assets', 'png'), gateways: REAL_GATEWAYS, servers: [],
    };
  }
  // What npm run ipfs:upload would leave behind, worked out here with the real CIDs (kubo settings).
  const png = Array.from({ length: 100 }, (_, i) => ({ name: `${String(i + 1).padStart(3, '0')}.png`, path: join(repo, 'assets', 'png', `${String(i + 1).padStart(3, '0')}.png`) }));
  const fixture = await writeIpfsFixture({
    sourceAssets: join(repo, 'assets'), dir: join(out, 'ipfs-assets'), siteUrl: SITE_URL,
    imagesCid: () => folderCid(readContents(png), 'kubo'),
    metadataCid: (files) => folderCid(readContents(files), 'kubo'),
  });
  // Two local gateways onto the same pinned folders.
  const pins = new Map([...fixture.byCid].map(([cid, files]) => [cid, { name: cid, files: new Map([...files].map(([n, p]) => [n, readFileSync(p)])), size: 0, at: '' }]));
  const a = await startFakePinata({ pins });
  const b = await startFakePinata({ pins });
  ipfsBuildEnv = { SPLATZ_ASSETS_DIR: fixture.assetsDir, SPLATZ_IPFS_FILE: fixture.ipfsFile };
  return {
    mode: 'SIMULATED IPFS', record: fixture.record, provenance: fixture.provenance, baseUri: `ipfs://${fixture.metadataCid}/`,
    imagesCid: fixture.imagesCid, metadataCid: fixture.metadataCid, fixture,
    metadataDir: join(fixture.assetsDir, 'ipfs-metadata'), pngDir: join(fixture.assetsDir, 'png'),
    gateways: [a.gateway, b.gateway], servers: [a, b],
  };
}

// The page's gateway requests: the simulated files, or the real gateways fetched by Node and handed over with the
// gateway's own CORS header, so the page still refuses a response the gateway did not allow.
async function routeGateways(page) {
  await page.route(GATEWAY_ROUTE, async (route) => {
    const url = new URL(route.request().url());
    const [, , cid, name] = url.pathname.split('/');
    if (!REAL_IPFS) {
      const body = fixtureFile(ipfs.fixture, cid, name);
      if (!body) return route.fulfill({ status: 404, body: 'not found' });
      return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: name.endsWith('.png') ? 'image/png' : 'application/json', body });
    }
    const busy = coolingFor(url.host);
    if (busy) return route.fulfill({ status: 429, headers: busy.acao ? { 'access-control-allow-origin': busy.acao } : {}, body: 'too many requests (the gateway asked to wait)' }).catch(() => {});
    try {
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30_000) });
      if (res.status === 429) noteBusy(url.host, res);
      const headers = {};
      const acao = res.headers.get('access-control-allow-origin');
      if (acao) headers['access-control-allow-origin'] = acao;
      return await route.fulfill({ status: res.status, headers, contentType: res.headers.get('content-type') || undefined, body: Buffer.from(await res.arrayBuffer()) });
    } catch { return route.abort().catch(() => {}); }
  });
}

// One IPFS file through the gateways in order until WANT_MATCHING_GATEWAYS give exactly the expected bytes.
// ok: at least MIN_MATCHING_GATEWAYS (one) matched and none gave different bytes. Busy gateways (429, 5xx) get a few
// more tries with a growing pause; a 429 also leaves that gateway alone for as long as it asks.
async function throughGateways(cid, name, expectedSha) {
  const good = [];
  const bad = [];
  for (const g of ipfs.gateways) {
    if (good.length >= WANT_MATCHING_GATEWAYS) break;
    const host = new URL(g).host;
    let result = 'no answer';
    for (let i = 1; i <= 3; i++) {
      if (REAL_IPFS && coolingFor(host)) { result = 'HTTP 429 (asked to wait)'; break; }
      try {
        const res = await fetch(`${g}${cid}/${name}`, { redirect: 'follow', signal: AbortSignal.timeout(60_000) });
        if (res.ok) { const sha = sha256(Buffer.from(await res.arrayBuffer())); result = sha === expectedSha ? 'match' : 'DIFFERENT BYTES'; break; }
        result = `HTTP ${res.status}`;
        if (res.status === 429 && REAL_IPFS) noteBusy(host, res);
        await res.body?.cancel().catch(() => {});
        if (res.status !== 429 && res.status < 500) break;
      } catch (err) { result = err.name; }
      if (i < 3) await new Promise((r) => setTimeout(r, 1500 * 2 ** (i - 1)));
    }
    (result === 'match' ? good : bad).push(`${host}${result === 'match' ? '' : `: ${result}`}`);
  }
  const ok = good.length >= MIN_MATCHING_GATEWAYS && !bad.some((b) => b.includes('DIFFERENT'));
  return { ok, good, bad, detail: `matched on ${good.length}: ${[...good, ...bad].join(', ')}` };
}
const fileSha = (path) => sha256(readFileSync(path));

// ---------- pages ----------
async function newPage(browser, account) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  // Never the real Base network: everything chain related goes to the fork.
  await page.route(/^https:\/\/([a-z-]+\.)?base\.org\//, (route) => route.abort());
  const problems = [];
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('dialog', (d) => d.dismiss());
  await page.addInitScript(installMockWallet, { rpcUrl: RPC, chainId: CHAIN_ID, account });
  await routeGateways(page);
  return { page, context, problems };
}
const waitFor = async (fn, what, ms = 60_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
};
const text = (page, sel) => page.locator(sel).innerText();

async function pullOnce(page, { first }) {
  if (first) {
    await page.locator('#coin').click();
    await page.locator('#modalTitle', { hasText: 'PULL A SPLATZ' }).waitFor();
    await page.locator('#modalBody').getByRole('button', { name: 'CONNECT WALLET', exact: true }).click();
    await page.locator('#modalTitle', { hasText: 'CONNECT WALLET' }).waitFor();
    await page.locator('#modal').getByRole('button', { name: 'Mock Wallet' }).click();
  } else {
    await page.locator('#modalBody').getByRole('button', { name: 'CRANK AGAIN', exact: true }).click();
    await page.locator('#modalTitle', { hasText: 'PULL A SPLATZ' }).waitFor();
    await page.locator('#modalBody').getByRole('button', { name: 'CONTINUE', exact: true }).click();
  }
  await page.locator('#modalTitle', { hasText: 'APPROVE IN WALLET' }).waitFor();
  await page.locator('#modalBody').getByRole('button', { name: 'DROP THE COIN', exact: true }).click();
  await page.locator('#modalTitle', { hasText: 'THE PEEL' }).waitFor({ timeout: 60_000 });
  await page.locator('#modal img.rimg').waitFor();
  return {
    id: Number((await text(page, '#modal .rnum')).replace('#', '')),
    name: await text(page, '#modal .rname'),
    src: await page.locator('#modal img.rimg').getAttribute('src'),
  };
}

async function ownerTxCost(fromBlock, toBlock) {
  const txs = [];
  for (let b = fromBlock; b <= toBlock; b++) {
    const block = await client.getBlock({ blockNumber: b, includeTransactions: true });
    for (const tx of block.transactions) {
      if (tx.from.toLowerCase() !== OWNER.toLowerCase()) continue;
      const r = await client.getTransactionReceipt({ hash: tx.hash });
      txs.push({ hash: tx.hash, gasUsed: r.gasUsed, cost: r.gasUsed * r.effectiveGasPrice + (r.l1Fee ? BigInt(r.l1Fee) : 0n) });
    }
  }
  return txs;
}

// ---------- the run ----------
async function main() {
  console.log(`Rehearsal: Base mainnet fork of ${FORK_URL} at ${RPC}. Owner ${OWNER}. Price 0.0004 ETH.`);
  const anvil = await startAnvil();
  const servers = [];
  let browser;
  try {
    const forkBlock = await client.getBlockNumber({ cacheTime: 0 });
    note(`forked Base at block ${forkBlock}`);
    // A plain wallet has no code. A wallet upgraded to a smart wallet with EIP-7702 (as Coinbase Wallet does) has only
    // a 23 byte delegation marker, 0xef0100 and the address of the wallet code. Either can own the machine. The
    // withdraw step below sends ETH to it on this fork, which runs the real wallet code.
    const ownerCode = (await client.getCode({ address: OWNER })) || '0x';
    const delegated = /^0xef0100[0-9a-f]{40}$/i.test(ownerCode);
    if (delegated) note(`owner wallet is a smart wallet (EIP-7702), its code is at 0x${ownerCode.slice(8)}`);
    check('owner wallet is a plain wallet or an EIP-7702 smart wallet on Base', ownerCode === '0x' || delegated);
    note(`owner wallet balance on real Base at the fork block: ${viem.formatEther(await balance(OWNER))} ETH`);

    // The launch build settings pass the real build check, and the rehearsal switch is refused by it.
    const real = buildCheck({});
    check('the launch settings (VITE_CHAIN=base, SITE_URL, no contract) pass the real build check', real.ok, real.text);
    const refused = buildCheck({ VITE_REHEARSAL_RPC_URL: RPC });
    check('the real build refuses the rehearsal RPC switch', !refused.ok && /VITE_REHEARSAL_RPC_URL/.test(refused.text));
    const refusedAssets = buildCheck({ SPLATZ_ASSETS_DIR: '/tmp', SPLATZ_IPFS_FILE: '/tmp/ipfs.json' });
    check('the real build refuses the test-only card set switches', !refusedAssets.ok && /SPLATZ_ASSETS_DIR/.test(refusedAssets.text) && /SPLATZ_IPFS_FILE/.test(refusedAssets.text));

    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    ipfs = await prepareIpfs();
    const baseUri = ipfs.baseUri;
    note(`card files: ${ipfs.mode}. Pictures ipfs://${ipfs.imagesCid}/, card files ${baseUri}, fingerprint ${ipfs.provenance}`);
    if (!REAL_IPFS) {
      note('assets/ipfs.json does not exist yet, so the upload result is SIMULATED (real CIDs worked out here, local gateways). Run this again after the real upload.');
      const fixtureCheck = ipfsRecordCheck({ assetsDir: ipfs.fixture.assetsDir });
      check('the simulated upload result passes the IPFS record check', fixtureCheck.problems.length === 0, fixtureCheck.problems.join(' '));
      const accepted = buildCheckArgs(['--assets-dir', ipfs.fixture.assetsDir]);
      check('the real build check accepts that record', accepted.ok, accepted.text);
      const current = JSON.parse(readFileSync(join(repo, 'assets', 'provenance.json'), 'utf8')).provenance;
      note(`the fingerprint moves from ${current} (card files with REPLACE_CID) to ${ipfs.provenance} (card files on IPFS), as expected`);
    } else {
      check('assets/ipfs.json matches the card files and the fingerprint', ipfsRecordCheck({ assetsDir: join(repo, 'assets') }).problems.length === 0);
      check('assets/provenance.json is the fingerprint recorded for the upload', JSON.parse(readFileSync(join(repo, 'assets', 'provenance.json'), 'utf8')).provenance === ipfs.provenance);
    }

    // Act as the owner and a buyer on the fork. The buyer is a fresh address with no code.
    await rpc('anvil_impersonateAccount', [OWNER]);
    await rpc('anvil_setBalance', [OWNER, viem.numberToHex(viem.parseEther('0.01'))]);
    const buyer = viem.getAddress(`0x${viem.keccak256(viem.toHex(`splatz rehearsal buyer ${forkBlock}`)).slice(-40)}`);
    check('buyer is a plain address with no code', (await client.getCode({ address: buyer })) === undefined, buyer);
    await rpc('anvil_impersonateAccount', [buyer]);
    await rpc('anvil_setBalance', [buyer, viem.numberToHex(viem.parseEther('0.01'))]);

    execFileSync(process.execPath, [join(repo, 'scripts', 'build-assets.mjs')], { cwd: repo, stdio: 'ignore', env: launchEnv({}) });
    buildSite(join(out, 'create'), '');
    servers.push(await serve(join(out, 'create'), CREATE_PORT));
    browser = await chromium.launch();

    // 1. Create the machine on the owner page.
    const startBlock = await client.getBlockNumber({ cacheTime: 0 });
    const ownerAtStart = await balance(OWNER);
    const admin = await newPage(browser, OWNER);
    await admin.page.goto(`http://127.0.0.1:${CREATE_PORT}/admin`);
    await admin.page.locator('#adCreate').waitFor();
    check('Base is picked from the start on the owner page', (await admin.page.locator('#cwNets input:checked').getAttribute('value')) === 'base');
    check('the owner field starts with the expected owner', (await admin.page.locator('#cwOwner').inputValue()) === OWNER);
    await admin.page.locator('#cwConnect').click();
    await admin.page.locator('#cwAccount', { hasText: `Connected: ${OWNER}` }).waitFor();
    check('no other-wallet warning when the owner wallet connects', await admin.page.locator('#cwNotOwner').isHidden());
    check('the card files address starts as the uploaded folder', (await admin.page.locator('#cwBase').inputValue()) === baseUri, baseUri);
    check('the page shows the fingerprint recorded for the upload', (await text(admin.page, '#cwProv')) === ipfs.provenance);
    await admin.page.locator('#cwCheck').click();
    await admin.page.locator('#cwReview').waitFor({ timeout: 120_000 });
    const found = [
      ...(await admin.page.locator('#cwBlockList li').allInnerTexts()).map((w) => `BLOCK: ${w}`),
      ...(await admin.page.locator('#cwOwnerWarnList li').allInnerTexts()).map((w) => `OWNER: ${w}`),
      ...(await admin.page.locator('#cwWarnList li').allInnerTexts()).map((w) => `WARNING: ${w}`),
    ];
    check('the review has nothing to tick: the card files came through the gateways byte for byte', found.length === 0
      && await admin.page.locator('#cwBlockBox').isHidden() && await admin.page.locator('#cwOwnerBox').isHidden() && await admin.page.locator('#cwWarnBox').isHidden(),
    found.map((w) => w.slice(0, 200)).join(' | '));
    const ipfsNotes = await admin.page.locator('#cwIpfsNotes .create-note').allInnerTexts().catch(() => []);
    for (const n of ipfsNotes) note(`owner page IPFS check: ${n}`);
    check('the owner page found the uploaded bytes of collection.json, 1.json and 001.png on at least 1 gateway each',
      ['collection.json', '1.json', '001.png'].every((f) => ipfsNotes.some((n) => n.includes(`/${f}: the uploaded bytes`) && !/through 0 of/.test(n))), ipfsNotes.join(' | '));
    check('the real-money confirm shows for Base', await admin.page.locator('#cwMainnet').isVisible());
    await admin.page.locator('#cwMainnetOk').check();
    await admin.page.locator('#cwSend').click();
    await admin.page.locator('#cwDone').waitFor({ timeout: 120_000 });
    const machine = viem.getAddress(await text(admin.page, '#cwAddress'));
    const matches = await admin.page.locator('#cwChecks div[data-ok="true"]').count();
    check('the panel created the machine and read it back: 7 of 7 lines match', matches === 7 && (await text(admin.page, '#cwDone')).includes('Everything matches'), machine);
    check('the done page says VITE_CHAIN=base and the new address', (await text(admin.page, '[data-var="VITE_CHAIN"]')) === 'base' && (await text(admin.page, '[data-var="VITE_CONTRACT_ADDRESS"]')) === machine);
    check('on chain: owner, price, base URI, sale closed, 100 left',
      (await readAt(machine, 'owner')) === OWNER && (await readAt(machine, 'price')) === PRICE
      && (await readAt(machine, 'contractURI')) === `${baseUri}collection.json`
      && (await readAt(machine, 'machineState'))[2] === false && (await readAt(machine, 'machineState'))[1] === 100n);
    check('on chain: the card fingerprint is the one recorded for the uploaded card files', (await readAt(machine, 'PROVENANCE')).toLowerCase() === ipfs.provenance.toLowerCase(), ipfs.provenance);

    // The done screen: publishing the source comes first, with the compiler Blockscout lists and the constructor arguments.
    const firstStep = admin.page.locator('#cwDone ol.create-steps > li').first();
    check('the done screen lists Publish the source code first', (await firstStep.getAttribute('id')) === 'cwPublish');
    check('the done screen gives the full compiler string', !!COMPILER && (await firstStep.innerText()).includes(COMPILER), COMPILER);
    const ctor = abi.find((x) => x.type === 'constructor');
    const ctorArgs = viem.encodeAbiParameters(ctor.inputs, [OWNER, baseUri, PRICE, ipfs.provenance]).slice(2);
    check('the constructor arguments on the done screen are the ones the machine was created with', (await text(admin.page, '[data-var="Constructor arguments"]')) === ctorArgs);
    const creationInput = (await client.getTransaction({ hash: (await ownerTxCost(startBlock + 1n, await client.getBlockNumber({ cacheTime: 0 })))[0].hash })).input;
    check('the creation transaction ends with exactly those arguments', creationInput.toLowerCase().endsWith(ctorArgs.toLowerCase()));
    const input = await (await fetch(`http://127.0.0.1:${CREATE_PORT}/source/SplatzMachine.input.json`)).json();
    check('the site serves the source file Blockscout needs', input.language === 'Solidity' && !!input.sources?.['src/SplatzMachine.sol']);
    // A reload loses nothing: the done screen comes back, read from the chain again.
    await admin.page.reload();
    await admin.page.locator('#cwShowDone').waitFor();
    await admin.page.locator('#cwShowDone').click();
    await admin.page.locator('#cwDone', { hasText: 'read the machine back again' }).waitFor({ timeout: 60_000 });
    check('after a reload, Show the done screen again gives the same constructor arguments', (await text(admin.page, '[data-var="Constructor arguments"]')) === ctorArgs);
    await admin.context.close();

    // 2. "Set VITE_CONTRACT_ADDRESS in Cloudflare and redeploy": the same build with the address.
    const withAddress = buildCheck({ VITE_CONTRACT_ADDRESS: machine });
    check('the launch settings with the new address pass the real build check', withAddress.ok, withAddress.text);
    buildSite(join(out, 'live'), machine);
    servers.push(await serve(join(out, 'live'), LIVE_PORT));
    const LIVE = `http://127.0.0.1:${LIVE_PORT}`;

    // 3. Open the sale on /admin.
    const owner = await newPage(browser, OWNER);
    await owner.page.goto(`${LIVE}/admin`);
    await owner.page.locator('#adSale', { hasText: 'Closed' }).waitFor({ timeout: 60_000 });
    check('the live owner page offers no Create panel on Base', await owner.page.locator('#adCreate').isHidden() && await owner.page.locator('#adCreateShow').isHidden());
    await owner.page.locator('#adConnect').click();
    await owner.page.locator('#adAccount', { hasText: 'is the owner.' }).waitFor();
    await owner.page.locator('#adOpen').click();
    await owner.page.locator('#adConfirmYes').click();
    await owner.page.locator('#adSale', { hasText: 'Open' }).waitFor({ timeout: 60_000 });
    check('the sale is open on chain', (await readAt(machine, 'machineState'))[2] === true);

    // 4. Three pulls on the main page as a buyer.
    const ownerBeforePulls = await balance(OWNER);
    const buyerPage = await newPage(browser, buyer);
    await buyerPage.page.goto(LIVE);
    await buyerPage.page.locator('#navPulled', { hasText: '0/100' }).waitFor({ timeout: 60_000 });
    const cards = JSON.parse(readFileSync(join(site, 'public', 'cards.json'), 'utf8')).cards;
    const pulled = [];
    for (let i = 0; i < 3; i++) {
      const peel = await pullOnce(buyerPage.page, { first: i === 0 });
      const card = cards.find((c) => c.id === peel.id);
      check(`pull ${i + 1}: The Peel shows card #${peel.id} ${card?.name}`, card && peel.name.toUpperCase().includes(card.name.toUpperCase()) && peel.src.endsWith(`/img/${String(peel.id).padStart(3, '0')}.webp`), peel.name);
      pulled.push(peel.id);
    }
    check('three different cards', new Set(pulled).size === 3, pulled.join(', '));
    await buyerPage.page.locator('#navPulled', { hasText: '3/100' }).waitFor({ timeout: 30_000 });
    check('the counter says 3/100', (await text(buyerPage.page, '#navPulled')) === '3/100');
    for (const n of pulled) {
      check(`on chain: card ${n} belongs to the buyer and tokenURI is ${baseUri}${n}.json`,
        (await readAt(machine, 'ownerOf', [BigInt(n)])) === buyer && (await readAt(machine, 'tokenURI', [BigInt(n)])) === `${baseUri}${n}.json`);
    }
    check('on chain: contractURI is base URI + collection.json', (await readAt(machine, 'contractURI')) === `${baseUri}collection.json`);
    // What a wallet or marketplace would fetch: the files behind tokenURI and contractURI, and each pulled card's picture.
    for (const n of pulled) {
      const card = await throughGateways(ipfs.metadataCid, `${n}.json`, fileSha(join(ipfs.metadataDir, `${n}.json`)));
      check(`tokenURI ${n}: ${n}.json comes through at least 1 gateway byte for byte, and none gives other bytes`, card.ok, card.detail);
      const image = JSON.parse(readFileSync(join(ipfs.metadataDir, `${n}.json`), 'utf8')).image;
      const pic = String(n).padStart(3, '0');
      check(`card ${n}'s picture is ipfs://<pictures folder>/${pic}.png`, image === `ipfs://${ipfs.imagesCid}/${pic}.png`);
      const png = await throughGateways(ipfs.imagesCid, `${pic}.png`, fileSha(join(ipfs.pngDir, `${pic}.png`)));
      check(`card ${n}'s picture comes through at least 1 gateway byte for byte, and none gives other bytes`, png.ok, png.detail);
    }
    const coll = await throughGateways(ipfs.metadataCid, 'collection.json', fileSha(join(ipfs.metadataDir, 'collection.json')));
    check('contractURI: collection.json comes through at least 1 gateway byte for byte, and none gives other bytes', coll.ok, coll.detail);
    check('on chain: 97 cards left', (await readAt(machine, 'machineState'))[1] === 97n);
    check('the machine holds exactly 3 x 0.0004 ETH', (await balance(machine)) === 3n * PRICE, `${viem.formatEther(await balance(machine))} ETH`);
    check('the owner paid nothing for the buyer\'s pulls', (await balance(OWNER)) === ownerBeforePulls);

    // 5. Withdraw.
    await owner.page.reload();
    await owner.page.locator('#adBalance', { hasText: '0.0012 ETH' }).waitFor({ timeout: 60_000 });
    await owner.page.locator('#adConnect').click();
    await owner.page.locator('#adAccount', { hasText: 'is the owner.' }).waitFor();
    const beforeWithdraw = await balance(OWNER);
    const blockBefore = await client.getBlockNumber({ cacheTime: 0 });
    await owner.page.locator('#adWithdraw').click();
    await owner.page.locator('#adConfirmYes').click();
    await owner.page.locator('#adBalance', { hasText: '0 ETH' }).waitFor({ timeout: 60_000 });
    const afterWithdraw = await balance(OWNER);
    const [withdrawTx] = await ownerTxCost(blockBefore + 1n, await client.getBlockNumber({ cacheTime: 0 }));
    const received = afterWithdraw - beforeWithdraw + withdrawTx.cost;
    check('withdraw: the owner received exactly 3 x 0.0004 = 0.0012 ETH', received === 3n * PRICE,
      `balance +${viem.formatEther(afterWithdraw - beforeWithdraw)} ETH after paying ${viem.formatEther(withdrawTx.cost)} ETH gas for the withdraw itself`);
    check('the machine is empty after withdraw', (await balance(machine)) === 0n);

    // 6. Close the sale, and a pull is refused.
    await owner.page.locator('#adClose').click();
    await owner.page.locator('#adConfirmYes').click();
    await owner.page.locator('#adSale', { hasText: 'Closed' }).waitFor({ timeout: 60_000 });
    check('the sale is closed on chain', (await readAt(machine, 'machineState'))[2] === false);
    let refusedWith = null;
    try {
      await client.simulateContract({ address: machine, abi, functionName: 'pull', value: PRICE, account: buyer });
    } catch (err) { refusedWith = err.walk?.((e) => e instanceof viem.ContractFunctionRevertedError)?.data?.errorName || err.shortMessage; }
    check('a pull is refused on chain with SaleClosed', refusedWith === 'SaleClosed', refusedWith);
    await buyerPage.page.reload();
    await buyerPage.page.locator('#navPulled', { hasText: '3/100' }).waitFor({ timeout: 60_000 });
    await buyerPage.page.locator('#coin').click();
    await buyerPage.page.locator('#modalTitle', { hasText: 'CLOSED FOR NOW' }).waitFor({ timeout: 30_000 });
    check('the main page says The Machine is closed for now and asks for no coin', (await text(buyerPage.page, '#modalBody')).includes('The Machine is closed for now.'));

    const costs = await ownerTxCost(startBlock + 1n, await client.getBlockNumber({ cacheTime: 0 }));
    const spent = ownerAtStart - (await balance(OWNER)) + 3n * PRICE;
    note(`owner sent ${costs.length} transactions (create, open, withdraw, close) and paid ${viem.formatEther(spent)} ETH in fork gas for them in all (the fork's own gas price, not Base's)`);
    const forkHeader = await client.getBlock({ blockNumber: forkBlock });
    const gas = costs.reduce((sum, t) => sum + t.gasUsed, 0n);
    const baseFee = forkHeader.baseFeePerGas ?? 0n;
    note(`at Base's real base fee at the fork block (${viem.formatGwei(baseFee)} gwei) those ${gas} gas would cost about ${viem.formatEther(gas * baseFee)} ETH, plus a small priority fee and Base's L1 data fee, which the fork does not charge`);
    check('no page errors', [...admin.problems, ...owner.problems, ...buyerPage.problems].length === 0, [...admin.problems, ...owner.problems, ...buyerPage.problems].join('; '));
  } finally {
    await browser?.close();
    await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
    await Promise.all((ipfs?.servers || []).map((s) => s.close()));
    anvil.kill('SIGTERM');
    // Put the site's own files back to the local build the tests and dev server use.
    execFileSync(process.execPath, [join(repo, 'scripts', 'build-assets.mjs')], { cwd: repo, stdio: 'ignore', env: { ...process.env, SITE_URL: '' } });
  }
}

main().then(() => {
  console.log(`\nREHEARSAL PASS (${ipfs?.mode}): ${steps.length} of ${steps.length} checks passed.`);
}, (err) => {
  if (!err.reported) console.error(err);
  console.log(`\nREHEARSAL FAIL: ${steps.filter((s) => s.ok).length} of ${steps.length} checks passed before it stopped.${err.reported ? '' : ` ${err.message}`}`);
  process.exitCode = 1;
});
