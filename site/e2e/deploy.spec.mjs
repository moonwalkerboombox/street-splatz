// "Create the machine" on the owner page, against a real anvil chain.
// It uses the test build of the owner page (no contract address, an https site address, anvil allowed).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeFunctionData, getAddress, numberToHex, parseEther, zeroAddress } from 'viem';
import { abi } from '../src/abi.js';
// The standard public CREATE2 factory the panel creates the machine through.
const CREATE2_FACTORY = '0x4e59b44847b379578588920cA78FbF26c0B4956C';
import { IPFS_GATEWAYS, IPFS_GATEWAY_ROUTE } from '../src/ipfs-gateways.js';
import { client, rpc } from './chain.mjs';
import { addWallet, expect, setWallet, test, wallet } from './fixtures.mjs';
import {
  DEPLOY_IPFS_URL, DEPLOY_SITE_URL, DEPLOY_URL, FIXTURE_DIR, FIXTURE_IMG_CID, FIXTURE_META_CID, LIVE_URL, MAINNET_URL, PREVIEW_URL, RPC_URL,
} from './ports.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const PROVENANCE = JSON.parse(readFileSync(join(here, '..', '..', 'assets', 'provenance.json'), 'utf8')).provenance;
const BASE_URI = `${DEPLOY_SITE_URL}/meta/`;
const SHOTS = join(here, '..', '.screens');

const $ = (page, id) => page.locator(`#${id}`);
const readAt = (address, functionName, args = []) => client.readContract({ address, abi, functionName, args });
// Wallet methods that would show the owner a prompt or change something.
const PROMPTS = ['eth_sendTransaction', 'wallet_switchEthereumChain', 'wallet_addEthereumChain'];
const prompts = async (page) => (await wallet(page)).requests.filter((m) => PROMPTS.includes(m));

// The test build's site address is not a real site, so its card files are served from this repo here.
// The public Base networks are cut off, so the tests never leave this computer.
async function offline(page) {
  await page.route(`${DEPLOY_SITE_URL}/meta/**`, (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop();
    let body;
    try { body = readFileSync(join(here, '..', 'public', 'meta', name), 'utf8'); } catch { return route.fulfill({ status: 404, body: 'not found' }); }
    body = body.replace(/"(image|external_link)": "https?:\/\/[^/"]+/g, `"$1": "${DEPLOY_SITE_URL}`);
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body });
  });
  await page.route(/^https:\/\/(sepolia|mainnet)\.base\.org\//, (route) => route.abort());
  await page.route(/^https:\/\/[^/]*\.invalid\//, (route) => route.abort());
  // The public IPFS gateways too. A test that needs them serves the files itself (ipfsGateways below).
  await page.route(GATEWAY_ROUTE, (route) => route.abort());
}
// Every public gateway the page tries (the panel asks each one for each file).
const GATEWAY_ROUTE = IPFS_GATEWAY_ROUTE;
const EXPECTED_DEFAULT = '0x068DD4e44b30A123104bc80402011c655c90B96d';
const NOT_EXPECTED = 'is not the owner wallet this site expects';
// Two real IPFS folder CIDs (dag-pb, sha2-256), one for the card files and one for the pictures.
const META_CID = FIXTURE_META_CID;
const IMG_CID = FIXTURE_IMG_CID;
// The IPFS record the deploy-ipfs build was made with (global-setup.mjs), and its files.
const FIXTURE = join(here, '..', FIXTURE_DIR);
const fixtureRecord = () => JSON.parse(readFileSync(join(FIXTURE, 'ipfs.json'), 'utf8'));
const GATEWAYS = IPFS_GATEWAYS.map((g) => new URL(g).host);
const N = GATEWAYS.length;
const BLOCKED = 'This machine cannot be created from this page yet.';

// Serves the stand-in IPFS folders of the deploy-ipfs build byte for byte, like real gateways would.
// up: which gateways answer; the others answer downStatus (504, or 429 like a rate limited public gateway).
// corrupt: [host, name] pairs that serve other bytes for that file. missing: names no gateway can find.
async function fixtureGateways(page, { up = GATEWAYS, corrupt = [], downStatus = 504, missing = [] } = {}) {
  const seen = [];
  await page.route(GATEWAY_ROUTE, (route) => {
    const url = new URL(route.request().url());
    seen.push(`${url.host}${url.pathname}`);
    const headers429 = downStatus === 429 ? { 'access-control-allow-origin': '*', 'retry-after': '900' } : {};
    if (!up.includes(url.host)) return route.fulfill({ status: downStatus, headers: headers429, body: downStatus === 429 ? 'too many requests' : 'gateway timeout' });
    const [, , cid, name] = url.pathname.split('/');
    if (missing.includes(name)) return route.fulfill({ status: 504, body: 'gateway timeout' });
    const headers = { 'access-control-allow-origin': '*' };
    const folder = cid === META_CID ? 'ipfs-metadata' : cid === IMG_CID ? 'png' : null;
    let body;
    try { body = folder && readFileSync(join(FIXTURE, folder, name)); } catch { body = null; }
    if (!body) return route.fulfill({ status: 404, headers, body: 'not found' });
    if (corrupt.some(([host, file]) => host === url.host && file === name)) body = Buffer.concat([body, Buffer.from(' ')]);
    return route.fulfill({ status: 200, headers, contentType: name.endsWith('.png') ? 'image/png' : 'application/json', body });
  });
  return seen;
}

// Serves the card files from this repo as if they were on IPFS. up: which gateways answer.
// image: what card 1's image line says. Every request is counted per gateway.
async function ipfsGateways(page, { up = GATEWAYS, image = `ipfs://${IMG_CID}/001.png` } = {}) {
  const seen = [];
  await page.route(GATEWAY_ROUTE, (route) => {
    const url = new URL(route.request().url());
    seen.push(`${url.host}${url.pathname}`);
    if (!up.includes(url.host)) return route.fulfill({ status: 504, body: 'gateway timeout' });
    const [, , cid, name] = url.pathname.split('/');
    const headers = { 'access-control-allow-origin': '*' };
    if (cid === META_CID && name === '1.json') {
      const card = JSON.parse(readFileSync(join(here, '..', 'public', 'meta', '1.json'), 'utf8'));
      return route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify({ ...card, image }) });
    }
    if (cid === META_CID && name === 'collection.json') {
      const coll = JSON.parse(readFileSync(join(here, '..', 'public', 'meta', 'collection.json'), 'utf8'));
      return route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify({ ...coll, image: `ipfs://${IMG_CID}/016.png` }) });
    }
    if (cid === IMG_CID && name === '001.png') {
      return route.fulfill({ status: 200, contentType: 'image/png', headers, body: readFileSync(join(here, '..', 'public', 'img', '001.png')) });
    }
    return route.fulfill({ status: 404, headers, body: 'not found' });
  });
  return seen;
}
const nonce = async (address) => Number(await rpc('eth_getTransactionCount', [address, 'latest']));

async function openPanel(page, account, options, url = DEPLOY_URL) {
  if (account) await addWallet(page, account, options);
  await offline(page);
  await page.goto(`${url}/admin`);
  await expect($(page, 'adCreate')).toBeVisible();
}
async function connect(page, account) {
  await $(page, 'cwConnect').click();
  await expect($(page, 'cwAccount')).toHaveText(`Connected: ${getAddress(account)}`);
}
const pickNetwork = (page, name) => page.locator('#cwNets label').filter({ hasText: name }).locator('input').check();
async function fill(page, { owner, baseUri, price } = {}) {
  if (owner != null) await $(page, 'cwOwner').fill(owner);
  if (baseUri != null) await $(page, 'cwBase').fill(baseUri);
  if (price != null) await $(page, 'cwPrice').fill(price);
}
const summary = (page, label) => $(page, 'cwSummary').locator('div').filter({ has: page.locator('dt', { hasText: new RegExp(`^${label}$`) }) }).locator('dd');

test('k. the panel creates a machine on anvil that matches what it showed', async ({ page, problems, who, chain }) => {
  await openPanel(page, who.deployer);
  // Filled in from the build: the site address plus /meta/, the default price and the fingerprint.
  await expect($(page, 'cwBase')).toHaveValue(BASE_URI);
  await expect($(page, 'cwPrice')).toHaveValue('0.0004');
  await expect($(page, 'cwProv')).toHaveText(PROVENANCE);
  await expect(page.locator('#cwNets input')).toHaveCount(3);
  // The owner starts as the wallet this build expects (anvil's owner account here).
  await expect($(page, 'cwOwner')).toHaveValue(getAddress(who.owner));

  await pickNetwork(page, 'Anvil');
  await connect(page, who.deployer);
  // Connecting another wallet does not change the owner, and the page says at once that it is not the expected one.
  await expect($(page, 'cwOwner')).toHaveValue(getAddress(who.owner));
  await expect($(page, 'cwNotOwner')).toBeVisible();
  await expect($(page, 'cwNotOwner')).toContainText(getAddress(who.owner));
  // The owner can be changed. Lower case comes back checksummed.
  await fill(page, { owner: who.owner.toLowerCase(), price: '0.00025' });
  await page.screenshot({ path: join(SHOTS, 'deploy-panel.png'), fullPage: true });
  await $(page, 'cwCheck').click();

  await expect($(page, 'cwReview')).toBeVisible();
  await expect(summary(page, 'Network')).toHaveText('Anvil, the local test chain');
  await expect(summary(page, 'Owner')).toContainText(getAddress(who.owner));
  await expect(summary(page, 'Owner')).toContainText('not the connected wallet');
  await expect(summary(page, 'Card files address')).toContainText(`${BASE_URI}1.json`);
  await expect(summary(page, 'Price')).toContainText('0.00025 ETH a pull');
  await expect(summary(page, 'Price')).toContainText('250000000000000 wei');
  await expect(summary(page, 'Card fingerprint')).toContainText(PROVENANCE);
  await expect(summary(page, 'Sale')).toContainText('Starts closed');
  await expect($(page, 'cwMainnet')).toBeHidden();
  // Sent from a wallet that is not the expected owner: one owner warning, in its own box, and the owner address
  // typed back before anything goes out. No tick box can stand in for it.
  await expect($(page, 'cwOwnerWarnList').locator('li')).toHaveCount(1);
  await expect($(page, 'cwOwnerWarnList')).toContainText(`The connected wallet ${getAddress(who.deployer)} ${NOT_EXPECTED}`);
  await expect($(page, 'cwWarnBox')).toBeHidden();
  await expect($(page, 'cwBlockBox')).toBeHidden();
  await expect($(page, 'cwSend')).toBeDisabled();
  await $(page, 'cwRetype').fill('0000');
  await expect($(page, 'cwSend')).toBeDisabled();
  expect(await prompts(page)).toEqual([]);
  await page.screenshot({ path: join(SHOTS, 'deploy-review.png'), fullPage: true });

  await $(page, 'cwRetype').fill(getAddress(who.owner).slice(-4));
  await $(page, 'cwSend').click();
  await expect($(page, 'cwDone')).toBeVisible({ timeout: 30_000 });
  const address = getAddress(await $(page, 'cwAddress').innerText());
  expect((await wallet(page)).sent).toHaveLength(1);
  // Sent as a call to the standard CREATE2 factory, which any wallet can make, not as a contract creation.
  const tx = await client.getTransaction({ hash: (await wallet(page)).sent[0] });
  expect(getAddress(tx.to)).toBe(getAddress(CREATE2_FACTORY));

  // What is really on chain.
  expect(await readAt(address, 'owner')).toBe(getAddress(who.owner));
  expect(await readAt(address, 'price')).toBe(parseEther('0.00025'));
  expect(await readAt(address, 'contractURI')).toBe(`${BASE_URI}collection.json`);
  expect(await readAt(address, 'PROVENANCE')).toBe(PROVENANCE);
  const [price, remaining, saleOpen] = await readAt(address, 'machineState');
  expect([price, remaining, saleOpen]).toEqual([parseEther('0.00025'), 100n, false]);
  // The same contract code the forge deploy script puts on chain.
  expect(await client.getCode({ address })).toBe(await client.getCode({ address: chain.address }));
  // A card's metadata address comes from the base URI too.
  const sendAs = async (from, data, value = 0n) => client.waitForTransactionReceipt({
    hash: await rpc('eth_sendTransaction', [{ from, to: address, data, value: numberToHex(value), gas: numberToHex(300_000) }]), pollingInterval: 50,
  });
  await sendAs(who.owner, encodeFunctionData({ abi, functionName: 'setSaleOpen', args: [true] }));
  await sendAs(who.crowd, encodeFunctionData({ abi, functionName: 'pull' }), parseEther('0.00025'));
  const [, , , bitmap] = await readAt(address, 'machineState');
  const id = [...Array(100)].map((_, i) => i + 1).find((n) => ((bitmap >> BigInt(n)) & 1n) === 1n);
  expect(await readAt(address, 'tokenURI', [BigInt(id)])).toBe(`${BASE_URI}${id}.json`);

  // The page read it back and says so, then says what to paste into Cloudflare.
  await expect($(page, 'cwDone')).toContainText('Everything matches what you saw before sending.');
  await expect($(page, 'cwChecks').locator('div[data-ok="true"]')).toHaveCount(7);
  await expect($(page, 'cwChecks')).toContainText('Contract code');
  await expect($(page, 'cwChecks')).not.toContainText('Does not match');
  await expect(page.locator('[data-var="VITE_CHAIN"]')).toHaveText('anvil');
  await expect(page.locator('[data-var="VITE_CONTRACT_ADDRESS"]')).toHaveText(address);
  // A price other than 0.0004 also gives the setting that keeps the "about 50 cents" note.
  await expect(page.locator('[data-var="VITE_FIFTY_CENT_PRICE_ETH"]')).toHaveText('0.00025');
  await expect($(page, 'cwPublish')).toHaveCount(0);
  await expect($(page, 'cwDone')).toContainText('Redeploy the site');
  await expect($(page, 'cwDone')).toContainText('select Open sale');
  await expect($(page, 'cwSend')).toBeHidden();
  await expect($(page, 'cwDone')).not.toContainText('null');
  await page.screenshot({ path: join(SHOTS, 'deploy-done.png'), fullPage: true });
  expect(problems).toEqual([]);

  // Back on the page later: the note about this machine shows only for its own network, and a second
  // machine there needs a tick first.
  await page.reload();
  await expect(page.locator('#cwNets input').first()).toBeChecked();
  await expect($(page, 'cwPrior')).toBeHidden();
  await pickNetwork(page, 'Anvil');
  await expect($(page, 'cwPrior')).toContainText(`Your earlier machine on Anvil is at ${address}`);
  await connect(page, who.deployer);
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwSend')).toBeDisabled();
  await $(page, 'cwAnother').check();
  // Still the wrong wallet, so the owner address must be typed back again.
  await expect($(page, 'cwSend')).toBeDisabled();
  await $(page, 'cwRetype').fill(getAddress(who.owner).slice(-4));
  await expect($(page, 'cwSend')).toBeEnabled();
  expect((await wallet(page)).sent).toHaveLength(0);

  // After a reload the done screen can be shown again, read back from the chain, with nothing sent.
  await page.reload();
  await pickNetwork(page, 'Anvil');
  await expect($(page, 'cwShowDone')).toBeVisible();
  await $(page, 'cwShowDone').click();
  // The sale was opened and a card pulled since, so those lines show what they are now; what can never change must match.
  await expect($(page, 'cwDone')).toContainText('This page read the machine back again.', { timeout: 30_000 });
  await expect($(page, 'cwChecks').locator('div[data-ok="true"]')).toHaveCount(3);
  await expect($(page, 'cwChecks').locator('div[data-ok="false"]')).toHaveCount(0);
  await expect($(page, 'cwChecks').locator('div[data-ok="now"]')).toHaveCount(4);
  await expect($(page, 'cwChecks')).toContainText('Contract code');
  await expect($(page, 'cwChecks').locator('div[data-ok="now"]').filter({ hasText: 'Cards left' })).toContainText('99');
  await expect(page.locator('[data-var="VITE_CONTRACT_ADDRESS"]')).toHaveText(address);
  await expect($(page, 'cwKeepOpen')).toContainText('Keep this tab open');
  expect((await wallet(page)).sent).toHaveLength(0);
});

test('k. every check refuses bad input before the wallet is asked anything', async ({ page, who }) => {
  await openPanel(page, who.owner);
  const good = { owner: getAddress(who.owner), baseUri: BASE_URI, price: '0.0004' };
  const checksummed = getAddress(who.owner);
  // Flip the case of one letter, which breaks the built in typo check.
  const at = [...checksummed].findIndex((c, i) => i > 1 && /[a-fA-F]/.test(c));
  const typo = checksummed.slice(0, at) + (checksummed[at] === checksummed[at].toLowerCase() ? checksummed[at].toUpperCase() : checksummed[at].toLowerCase()) + checksummed.slice(at + 1);
  const cases = [
    [{ owner: '' }, 'Enter the owner wallet address.'],
    [{ owner: 'hello' }, 'is not a wallet address'],
    [{ owner: '0x1234' }, 'is not a wallet address'],
    [{ owner: zeroAddress }, 'cannot be the zero address'],
    [{ owner: typo }, 'has a typo in it'],
    [{ owner: '0x0000000000000000000000000000000000000001' }, 'special address that nobody controls'],
    [{ owner: '0x000000000000000000000000000000000000dEaD' }, 'special address that nobody controls'],
    [{ owner: '0x4200000000000000000000000000000000000006' }, 'special address that nobody controls'],
    [{ owner: '0xdEAD000000000000000042069420694206942069' }, 'special address that nobody controls'],
    [{ baseUri: '' }, 'Enter the card files address.'],
    [{ baseUri: 'http://splatz.example/meta/' }, 'must start with https:// or ipfs://'],
    [{ baseUri: 'IPFS://' + META_CID + '/' }, 'must start with https:// or ipfs://'],
    [{ baseUri: 'ipfs://bafy/meta/' }, 'nothing after it'],
    [{ baseUri: 'ipfs://bafy/' }, 'does not have a valid IPFS folder CID'],
    [{ baseUri: `ipfs://${META_CID}` }, 'must end with a slash'],
    [{ baseUri: `ipfs://${META_CID}/meta/` }, 'nothing after it'],
    [{ baseUri: `ipfs://${META_CID}//` }, 'nothing after it'],
    [{ baseUri: 'ipfs:///' }, 'needs the folder CID'],
    [{ baseUri: `ipfs://${META_CID.toUpperCase()}/` }, 'does not have a valid IPFS folder CID'],
    [{ baseUri: `ipfs://${META_CID.slice(0, -1)}/` }, 'does not have a valid IPFS folder CID'],
    [{ baseUri: 'ipfs://bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy/' }, 'does not have a valid IPFS folder CID'],
    [{ baseUri: 'ipfs://QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbd0/' }, 'does not have a valid IPFS folder CID'],
    [{ baseUri: `ipfs://${META_CID}/?x=/` }, 'nothing after it'],
    [{ baseUri: `ipfs://user@${META_CID}/` }, 'nothing after it'],
    [{ baseUri: 'https://splatz.example/meta' }, 'must end with a slash'],
    [{ baseUri: 'https://splatz.example/my meta/' }, 'a space or an odd character'],
    [{ baseUri: 'https://localhost:5173/meta/' }, 'localhost'],
    [{ baseUri: 'https://127.0.0.1:4610/meta/' }, 'not a number address'],
    [{ baseUri: 'https://[::1]/meta/' }, 'not a number address'],
    [{ baseUri: 'https://10.0.0.5/meta/' }, 'not a number address'],
    [{ baseUri: 'https://192.168.1.2/meta/' }, 'not a number address'],
    [{ baseUri: 'https://0x7f.1/meta/' }, 'not a number address'],
    [{ baseUri: 'https://localhost./meta/' }, 'a dot at the end'],
    [{ baseUri: 'https://foo.localhost./meta/' }, 'a dot at the end'],
    [{ baseUri: 'https://foo.localhost/meta/' }, 'localhost'],
    [{ baseUri: 'https://splatz/meta/' }, 'localhost'],
    [{ baseUri: 'https://splatz.example/meta/?x=/' }, 'cannot have a ? or #'],
    [{ baseUri: 'https://splatz.example/meta/#/' }, 'cannot have a ? or #'],
    [{ baseUri: 'https://splatz.example/meta/?/' }, 'cannot have a ? or #'],
    [{ baseUri: 'https://splatz.example:8443/meta/' }, 'cannot have a port'],
    [{ baseUri: 'https://splatz.example//meta/' }, 'two slashes in a row'],
    [{ baseUri: 'https://user@splatz.example/meta/' }, 'not a web address'],
    [{ price: '' }, 'Enter the price in ETH'],
    [{ price: 'abc' }, 'Enter the price in ETH'],
    [{ price: '0,0003' }, 'Enter the price in ETH'],
    [{ price: '3e-4' }, 'Enter the price in ETH'],
    [{ price: '-0.0003' }, 'Enter the price in ETH'],
    [{ price: '0' }, 'The price cannot be zero.'],
    [{ price: '0.0000009' }, 'from 0.000001 ETH to 0.1 ETH'],
    [{ price: '0.1000001' }, 'from 0.000001 ETH to 0.1 ETH'],
    [{ price: '300000000000000' }, 'from 0.000001 ETH to 0.1 ETH'],
    [{ price: '0.0000000000000000001' }, 'too many decimal places'],
  ];
  for (const [bad, message] of cases) {
    await fill(page, { ...good, ...bad });
    await $(page, 'cwCheck').click();
    await expect($(page, 'cwErrors'), JSON.stringify(bad)).toContainText(message);
    await expect($(page, 'cwErrors').locator('li')).toHaveCount(1);
    await expect($(page, 'cwReview')).toBeHidden();
    await expect($(page, 'cwStatus')).toContainText('Nothing was sent.');
  }
  // Nothing so far touched the wallet at all.
  expect((await wallet(page)).requests).toEqual([]);

  // The edges of the price range are allowed, and the ETH amount converts to wei exactly.
  for (const [price, wei] of [['0.000001', '1000000000000'], ['0.1', '100000000000000000'], ['.000123456789012345', '123456789012345']]) {
    await fill(page, { ...good, price });
    await $(page, 'cwCheck').click();
    await expect(summary(page, 'Price')).toContainText(`${wei} wei`);
    await $(page, 'cwEdit').click();
  }
  await expect($(page, 'cwErrors')).toBeHidden();
  expect((await wallet(page)).requests).toEqual([]);
});

test('k. a closed wallet prompt leaves the panel ready to try again', async ({ page, problems, who }) => {
  await openPanel(page, who.owner, { rejectTx: true });
  await pickNetwork(page, 'Anvil');
  await connect(page, who.owner);
  await $(page, 'cwCheck').click();
  await $(page, 'cwSend').click();
  await expect($(page, 'cwStatus')).toHaveText('You closed the wallet request. Nothing was sent. You can try again.');
  expect((await wallet(page)).sent).toHaveLength(0);
  await expect($(page, 'cwSend')).toBeEnabled();
  await expect($(page, 'cwDone')).toBeHidden();

  // The same details still work once the owner approves.
  await setWallet(page, { rejectTx: false });
  await $(page, 'cwSend').click();
  await expect($(page, 'cwDone')).toContainText('Everything matches what you saw before sending.', { timeout: 30_000 });
  expect(await readAt(getAddress(await $(page, 'cwAddress').innerText()), 'owner')).toBe(getAddress(who.owner));
  expect(problems).toEqual([]);
});

test('k. a wallet on another network is switched, or the panel says it could not be', async ({ page, who }) => {
  // The wallet does not know the chain yet: the page asks it to add it, then creates the machine.
  await openPanel(page, who.owner, { wrongChain: true, onSwitch: 'unknown' });
  await pickNetwork(page, 'Anvil');
  await connect(page, who.owner);
  await $(page, 'cwCheck').click();
  await $(page, 'cwSend').click();
  await expect($(page, 'cwDone')).toBeVisible({ timeout: 30_000 });
  const asked = (await wallet(page)).requests;
  expect(asked).toContain('wallet_addEthereumChain');
  expect(asked.indexOf('wallet_addEthereumChain')).toBeLessThan(asked.indexOf('eth_sendTransaction'));
});

test('k. a refused network switch sends nothing', async ({ page, who }) => {
  await openPanel(page, who.owner, { wrongChain: true, onSwitch: 'reject' });
  await pickNetwork(page, 'Anvil');
  await connect(page, who.owner);
  await $(page, 'cwCheck').click();
  await $(page, 'cwSend').click();
  await expect($(page, 'cwStatus')).toContainText('Your wallet did not switch to Anvil. Nothing was sent.');
  expect((await wallet(page)).requests).not.toContain('eth_sendTransaction');
  await expect($(page, 'cwSend')).toBeEnabled();
});

test('k. Base needs an extra confirm, and a wallet that cannot reach Base sends nothing', async ({ page, who }) => {
  // The build made after the card files went to IPFS, with the gateways serving exactly the uploaded files.
  await openPanel(page, who.owner, {}, DEPLOY_IPFS_URL);
  await fixtureGateways(page);
  await pickNetwork(page, 'Base, the real launch');
  await connect(page, who.owner);
  await expect($(page, 'cwBase')).toHaveValue(`ipfs://${META_CID}/`);
  await $(page, 'cwCheck').click();
  await expect(summary(page, 'Network')).toHaveText('Base, the real launch (recommended)');
  // The expected owner, sending from its own wallet, the uploaded card files: nothing to warn about.
  await expect($(page, 'cwWarnBox')).toBeHidden();
  await expect($(page, 'cwOwnerBox')).toBeHidden();
  await expect($(page, 'cwBlockBox')).toBeHidden();
  await expect($(page, 'cwMainnet')).toBeVisible();
  await expect($(page, 'cwMainnet')).toContainText('This is real money and cannot be undone.');
  await expect($(page, 'cwSend')).toBeDisabled();
  // Even a forced click does nothing before the box is ticked.
  await $(page, 'cwSend').dispatchEvent('click');
  await page.waitForTimeout(300);
  expect(await prompts(page)).toEqual([]);

  await $(page, 'cwMainnetOk').check();
  await expect($(page, 'cwSend')).toBeEnabled();
  await $(page, 'cwSend').click();
  // The test wallet only knows anvil, so it cannot move to Base.
  await expect($(page, 'cwStatus')).toContainText('Your wallet is not on Base and could not switch. Nothing was sent.');
  const asked = (await wallet(page)).requests;
  expect(asked).toContain('wallet_switchEthereumChain');
  expect(asked).not.toContain('eth_sendTransaction');
});

test('k. a wallet with no ETH, or too little, is told so and nothing is created', async ({ page, who }) => {
  await rpc('anvil_setBalance', [who.stranger, '0x0']);
  await openPanel(page, who.stranger);
  await pickNetwork(page, 'Anvil');
  await connect(page, who.stranger);
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwOwnerWarnList')).toContainText(NOT_EXPECTED);
  await $(page, 'cwRetype').fill(getAddress(who.owner).slice(-4));
  await $(page, 'cwSend').click();
  await expect($(page, 'cwStatus')).toContainText('This wallet does not have enough ETH on Anvil to pay the network fee. Nothing was sent.');
  expect((await wallet(page)).requests).not.toContain('eth_sendTransaction');

  // Some ETH, but not enough for the fee: the wallet turns it down and the page explains.
  await rpc('anvil_setBalance', [who.stranger, numberToHex(1000n)]);
  await $(page, 'cwSend').click();
  await expect($(page, 'cwStatus')).toContainText('does not have enough ETH');
  expect((await wallet(page)).sent).toHaveLength(0);
});

test('k. a smart wallet that cannot send a contract creation still creates the machine', async ({ page, who }) => {
  await openPanel(page, who.owner, { smartWallet: true });
  await pickNetwork(page, 'Anvil');
  await connect(page, who.owner);
  await $(page, 'cwCheck').click();
  await $(page, 'cwSend').click();
  await expect($(page, 'cwDone')).toBeVisible({ timeout: 30_000 });
  const address = getAddress(await $(page, 'cwAddress').innerText());
  expect(await readAt(address, 'owner')).toBe(getAddress(who.owner));
  expect((await wallet(page)).sent).toHaveLength(1);
});

test('k. a confirmed transaction that created no machine is never taken as a failure', async ({ page, who }) => {
  // What a Coinbase Wallet did on Base: it confirmed its own upgrade transaction and created nothing. The page must not
  // invite a second send on that alone, as the real transaction may still come.
  await openPanel(page, who.owner, { confirmNoop: true });
  await pickNetwork(page, 'Anvil');
  await connect(page, who.owner);
  await $(page, 'cwCheck').click();
  await $(page, 'cwSend').click();
  await expect($(page, 'cwStatus')).toContainText('the machine is not on Anvil yet. Do not send it again.', { timeout: 30_000 });
  const receipt = await client.getTransactionReceipt({ hash: (await wallet(page)).sent[0] });
  expect(receipt.status).toBe('success');
  await expect($(page, 'cwDone')).toBeHidden();
  await expect($(page, 'cwSend')).toBeHidden();
  await expect($(page, 'cwRecheck')).toBeVisible();
  await $(page, 'cwRecheck').click();
  await expect($(page, 'cwStatus')).toContainText('The machine is not on Anvil yet. Do not send it again.', { timeout: 30_000 });
  // Only the owner saying so lets a new one go out, and only one: a second "not yet" locks the form again.
  await $(page, 'cwAnother').check();
  await $(page, 'cwCheck').click();
  await $(page, 'cwSend').click();
  await expect($(page, 'cwStatus')).toContainText('the machine is not on Anvil yet. Do not send it again.', { timeout: 30_000 });
  await expect($(page, 'cwAnother')).not.toBeChecked();
  await expect($(page, 'cwSend')).toBeHidden();
  await expect($(page, 'cwForm')).toBeHidden();
  expect((await wallet(page)).sent).toHaveLength(2);
  await setWallet(page, { confirmNoop: false });
  await $(page, 'cwAnother').check();
  await $(page, 'cwCheck').click();
  await $(page, 'cwSend').click();
  await expect($(page, 'cwDone')).toBeVisible({ timeout: 30_000 });
});

test('k. a wallet hash that never confirms still finds the machine at the planned address', async ({ page, who }) => {
  await openPanel(page, who.owner, { fakeHash: true });
  await pickNetwork(page, 'Anvil');
  await connect(page, who.owner);
  await $(page, 'cwCheck').click();
  await $(page, 'cwSend').click();
  await expect($(page, 'cwDone')).toBeVisible({ timeout: 40_000 });
  const address = getAddress(await $(page, 'cwAddress').innerText());
  expect(await readAt(address, 'owner')).toBe(getAddress(who.owner));
});

test('k. a wallet that sends but never answers: Check again finds the machine', async ({ page, who }) => {
  await openPanel(page, who.owner, { lateSend: true });
  await pickNetwork(page, 'Anvil');
  await connect(page, who.owner);
  await $(page, 'cwCheck').click();
  await $(page, 'cwSend').click();
  await expect($(page, 'cwPrior')).toContainText('never heard back');
  await expect($(page, 'cwSend')).toBeHidden();
  await expect($(page, 'cwRecheck')).toBeVisible();
  await $(page, 'cwRecheck').click();
  await expect($(page, 'cwDone')).toBeVisible({ timeout: 30_000 });
  const address = getAddress(await $(page, 'cwAddress').innerText());
  expect(await readAt(address, 'owner')).toBe(getAddress(who.owner));
  expect((await wallet(page)).sent).toHaveLength(1);
});

test('k. a wallet that reports a refusal after sending: the page sees the machine and stays locked', async ({ page, who }) => {
  await openPanel(page, who.owner, { refuseAfterSend: true });
  await pickNetwork(page, 'Anvil');
  await connect(page, who.owner);
  await $(page, 'cwCheck').click();
  await $(page, 'cwSend').click();
  await expect($(page, 'cwStatus')).toContainText('but a machine has appeared on Anvil. Do not send another.', { timeout: 30_000 });
  await expect($(page, 'cwSend')).toBeHidden();
  await $(page, 'cwRecheck').click();
  await expect($(page, 'cwDone')).toBeVisible({ timeout: 30_000 });
});

test('k. with site storage blocked, the page still will not send twice in one visit', async ({ page, who }) => {
  await page.addInitScript(() => {
    const deny = () => { throw new DOMException('blocked', 'SecurityError'); };
    Object.defineProperty(window, 'localStorage', { get: () => ({ getItem: deny, setItem: deny, removeItem: deny }) });
  });
  await openPanel(page, who.owner, { confirmNoop: true });
  await pickNetwork(page, 'Anvil');
  await connect(page, who.owner);
  await $(page, 'cwCheck').click();
  await $(page, 'cwSend').click();
  await expect($(page, 'cwStatus')).toContainText('the machine is not on Anvil yet. Do not send it again.', { timeout: 30_000 });
  await expect($(page, 'cwSend')).toBeHidden();
  await expect($(page, 'cwForm')).toBeHidden();
});

test('k. a creation that fails on chain is reported as failed', async ({ page, who }) => {
  // Too little gas, so the network takes the transaction and it fails.
  await openPanel(page, who.owner, { txGas: 400_000 });
  await pickNetwork(page, 'Anvil');
  await connect(page, who.owner);
  await $(page, 'cwCheck').click();
  await $(page, 'cwSend').click();
  await expect($(page, 'cwStatus')).toContainText('The network turned the request down, so no machine was created.');
  expect((await wallet(page)).sent).toHaveLength(1);
  const receipt = await client.getTransactionReceipt({ hash: (await wallet(page)).sent[0] });
  expect(receipt.status).toBe('reverted');
  await expect($(page, 'cwDone')).toBeHidden();
  await expect($(page, 'cwSend')).toBeEnabled();
});

test('k. the panel is hidden on a build that already has a machine', async ({ page, problems }) => {
  await page.goto(`${LIVE_URL}/admin`);
  await expect(page.locator('#adSale')).toHaveText('Open');
  await expect($(page, 'adCreate')).toBeHidden();
  // The owner can still ask for it, and a real build never offers the test chain.
  await $(page, 'adCreateShow').click();
  await expect($(page, 'adCreate')).toBeVisible();
  await expect(page.locator('#cwNets label')).toHaveText(['Base, the real launch (recommended)', 'Base Sepolia, an optional free test']);
  await expect(page.locator('#cwNets input:checked')).toHaveValue('base');
  // A build with no VITE_OWNER_ADDRESS expects the owner's wallet.
  await expect($(page, 'cwOwner')).toHaveValue(EXPECTED_DEFAULT);
  // The owner controls stay, since this site has a machine.
  await expect(page.locator('#adLive')).toBeVisible();
  expect(problems).toEqual([]);
});

test('k. a preview build shows the panel, without the test chain', async ({ page }) => {
  await offline(page);
  await page.goto(`${PREVIEW_URL}/admin`);
  // No machine yet: only the panel and one line about the controls, not a page of empty boxes.
  await expect(page.locator('#adLive')).toBeHidden();
  await expect(page.locator('#adPreviewNote')).toBeVisible();
  // This build's site address is not a public https address, and the panel says how to fix that.
  await expect($(page, 'cwSiteWarn')).toContainText('is not a public https address');
  await expect($(page, 'cwSiteWarn')).toContainText('add SITE_URL in Cloudflare');
  await expect($(page, 'adCreate')).toBeVisible();
  await expect($(page, 'adCreateShow')).toBeHidden();
  await expect(page.locator('#cwNets label')).toHaveText(['Base, the real launch (recommended)', 'Base Sepolia, an optional free test']);
  // Base is picked from the start. Base Sepolia is there, but optional.
  await expect(page.locator('#cwNets input:checked')).toHaveValue('base');
  await expect(page.locator('#cwNets input').first()).toBeChecked();
  await expect($(page, 'cwOwner')).toHaveValue(EXPECTED_DEFAULT);
  // The card files address built from it is refused too.
  await expect($(page, 'cwBase')).toHaveValue(`${LIVE_URL}/meta/`);
  await $(page, 'cwOwner').fill('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwErrors')).toContainText('must start with https:// or ipfs://');
});

test('k. a site on Base mainnet never offers the panel', async ({ page }) => {
  await offline(page);
  for (const path of ['/admin', '/admin?create']) {
    await page.goto(`${MAINNET_URL}${path}`);
    await expect(page.locator('#adLive')).toBeVisible();
    await expect($(page, 'adCreate')).toBeHidden();
    await expect($(page, 'adCreateShow')).toBeHidden();
  }
});

// Cuts the page off from reading the chain (eth_call) while leaving everything else alone.
const RPC_ROUTE = new RegExp(`^${RPC_URL.replace(/[.]/g, '\\.')}/?$`);
const blockReads = (page) => page.route(RPC_ROUTE, (route) => (/"eth_call"/.test(route.request().postData() || '') ? route.abort() : route.fallback()));

test('k. created but not read back: the page never sends a second one, and Check again finishes the job', async ({ page, who }) => {
  test.setTimeout(90_000);
  const before = await nonce(who.owner);
  await openPanel(page, who.owner);
  await pickNetwork(page, 'Anvil');
  await connect(page, who.owner);
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwSend')).toBeEnabled();
  await blockReads(page);
  await $(page, 'cwSend').click();
  await expect($(page, 'cwStatus')).toContainText('could not read it back. Do not send it again.', { timeout: 30_000 });
  // Locked: no Send button, no form, only the note with Check again.
  await expect($(page, 'cwSend')).toBeHidden();
  await expect($(page, 'cwForm')).toBeHidden();
  await expect($(page, 'cwPrior')).toContainText('has not finished checking it');
  await expect($(page, 'cwRecheck')).toBeVisible();
  await $(page, 'cwSend').dispatchEvent('click');
  await page.waitForTimeout(300);
  expect((await wallet(page)).sent).toHaveLength(1);

  // A reload remembers it, picks its network and stays locked.
  await page.unroute(RPC_ROUTE);
  await page.reload();
  await expect(page.locator('#cwNets label').filter({ hasText: 'Anvil' }).locator('input')).toBeChecked();
  await expect($(page, 'cwForm')).toBeHidden();
  await expect($(page, 'cwReview')).toBeHidden();
  await $(page, 'cwRecheck').click();
  await expect($(page, 'cwDone')).toContainText('Everything matches what you saw before sending.', { timeout: 30_000 });
  await expect($(page, 'cwChecks').locator('div[data-ok="true"]')).toHaveCount(7);
  expect((await wallet(page)).sent).toHaveLength(0);
  expect(await nonce(who.owner)).toBe(before + 1);
});

test('k. sent but not confirmed: the page waits, never resends, and Check again picks it up', async ({ page, who }) => {
  test.setTimeout(90_000);
  const before = await nonce(who.owner);
  await openPanel(page, who.owner);
  await pickNetwork(page, 'Anvil');
  await connect(page, who.owner);
  await $(page, 'cwCheck').click();
  await rpc('evm_setAutomine', [false]);
  try {
    await $(page, 'cwSend').click();
    await expect($(page, 'cwStatus')).toContainText('has not confirmed it yet. Do not send it again.', { timeout: 30_000 });
    await expect($(page, 'cwSend')).toBeHidden();
    await expect($(page, 'cwForm')).toBeHidden();
    await expect($(page, 'cwPrior')).toContainText('it is not confirmed yet. Do not send another one.');
    expect((await wallet(page)).sent).toHaveLength(1);

    await page.reload();
    await expect($(page, 'cwForm')).toBeHidden();
    await $(page, 'cwRecheck').click();
    await expect($(page, 'cwStatus')).toContainText('has not confirmed it yet. Do not send it again.');
    await expect($(page, 'cwForm')).toBeHidden();

    await rpc('evm_mine');
    await $(page, 'cwRecheck').click();
    await expect($(page, 'cwDone')).toContainText('Everything matches what you saw before sending.', { timeout: 30_000 });
  } finally {
    await rpc('evm_setAutomine', [true]);
  }
  expect((await wallet(page)).sent).toHaveLength(0);
  expect(await nonce(who.owner)).toBe(before + 1);
});

test('k. a wallet that never answers locks the form until the owner has checked their wallet', async ({ page, who }) => {
  await openPanel(page, who.owner, { failTx: true });
  await pickNetwork(page, 'Anvil');
  await connect(page, who.owner);
  await $(page, 'cwCheck').click();
  await $(page, 'cwSend').click();
  await expect($(page, 'cwStatus')).toContainText("Look at your wallet's activity list before you try again.");
  await expect($(page, 'cwStatus')).not.toContainText('Nothing was sent');
  await expect($(page, 'cwPrior')).toContainText('never heard back');
  await expect($(page, 'cwForm')).toBeHidden();
  await expect($(page, 'cwSend')).toBeHidden();

  // Once the owner says nothing went out, the same page can try again.
  await setWallet(page, { failTx: false });
  await $(page, 'cwAnother').check();
  await $(page, 'cwCheck').click();
  await $(page, 'cwSend').click();
  await expect($(page, 'cwDone')).toBeVisible({ timeout: 30_000 });
  expect((await wallet(page)).sent).toHaveLength(1);
});

test('k. a wallet that changes network during the prompt is told so, and nothing is locked', async ({ page, who }) => {
  await openPanel(page, who.owner, { holdTx: true });
  await pickNetwork(page, 'Anvil');
  await connect(page, who.owner);
  await $(page, 'cwCheck').click();
  await $(page, 'cwSend').click();
  await expect($(page, 'cwStatus')).toContainText('Approve the request in your wallet.');
  await setWallet(page, { chainId: '0x1', holdTx: false });
  await expect($(page, 'cwStatus')).toContainText('Your wallet is not on Anvil and could not switch. Nothing was sent.');
  await expect($(page, 'cwStatus')).toContainText('tap the network name');
  expect((await wallet(page)).sent).toHaveLength(0);
  await expect($(page, 'cwPrior')).toBeHidden();
  await expect($(page, 'cwSend')).toBeEnabled();
});

test('k. an owner that is a contract, or the wrong card files, need a tick before sending', async ({ page, who, chain }) => {
  await openPanel(page, who.owner);
  await pickNetwork(page, 'Anvil');
  await connect(page, who.owner);
  // The machine from the deploy script is a contract, not a wallet.
  await fill(page, { owner: chain.address, baseUri: 'https://cards.invalid/files/' });
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwWarnBox')).toContainText('The owner address is a contract on Anvil');
  await expect($(page, 'cwOwnerWarnList')).toContainText(`The owner ${chain.address} ${NOT_EXPECTED}`);
  await expect($(page, 'cwWarnBox')).not.toContainText(NOT_EXPECTED);
  await expect($(page, 'cwWarnBox')).toContainText('ends in /files/ and not in /meta/');
  await expect($(page, 'cwWarnBox')).toContainText('but this site was built for https://splatz.example');
  await expect($(page, 'cwWarnBox')).toContainText('could not open the card files');
  await expect($(page, 'cwSend')).toBeDisabled();
  await $(page, 'cwSend').dispatchEvent('click');
  await page.waitForTimeout(300);
  expect(await prompts(page)).toEqual([]);
  await $(page, 'cwWarnOk').check();
  // The tick does not cover the owner: its address must be typed back too.
  await expect($(page, 'cwSend')).toBeDisabled();
  await $(page, 'cwRetype').fill(chain.address.slice(-4));
  await expect($(page, 'cwSend')).toBeEnabled();

  // Card files that load, on this site, with the expected owner's own wallet: no warnings at all.
  await $(page, 'cwEdit').click();
  await fill(page, { owner: getAddress(who.owner), baseUri: BASE_URI });
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwReview')).toBeVisible();
  await expect($(page, 'cwWarnBox')).toBeHidden();
  await expect($(page, 'cwSend')).toBeEnabled();
  expect(await prompts(page)).toEqual([]);
});

test('k. on Base, an owner other than the connected wallet must be typed back', async ({ page, who }) => {
  await openPanel(page, who.deployer, {}, DEPLOY_IPFS_URL);
  await fixtureGateways(page);
  await pickNetwork(page, 'Base, the real launch');
  await connect(page, who.deployer);
  await fill(page, { owner: getAddress(who.owner) });
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwRetypeBox')).toBeVisible();
  // This test cannot reach Base, so the owner check could not run and says so.
  await expect($(page, 'cwWarnBox')).toContainText('could not check the owner address on Base');
  await expect($(page, 'cwOwnerWarnList')).toContainText(`The connected wallet ${getAddress(who.deployer)} ${NOT_EXPECTED}`);
  await expect($(page, 'cwBlockBox')).toBeHidden();
  await $(page, 'cwWarnOk').check();
  await $(page, 'cwMainnetOk').check();
  await expect($(page, 'cwSend')).toBeDisabled();
  await $(page, 'cwRetype').fill('0000');
  await expect($(page, 'cwSend')).toBeDisabled();
  await $(page, 'cwRetype').fill(getAddress(who.owner).slice(-4).toLowerCase());
  await expect($(page, 'cwSend')).toBeEnabled();
  expect(await prompts(page)).toEqual([]);
});

test('k. Base is the network picked from the start, and Base Sepolia is optional', async ({ page, who }) => {
  await openPanel(page, who.owner);
  await expect(page.locator('#cwNets input:checked')).toHaveValue('base');
  await expect(page.locator('#cwNets label').first()).toHaveText('Base, the real launch (recommended)');
  await expect(page.locator('#cwNets label').nth(1)).toHaveText('Base Sepolia, an optional free test');
  await expect(page.locator('#cwNetSet')).toContainText('Base Sepolia is an optional free test network.');
  await connect(page, who.owner);
  await $(page, 'cwCheck').click();
  await expect(summary(page, 'Network')).toHaveText('Base, the real launch (recommended)');
  await expect($(page, 'cwMainnet')).toBeVisible();
  // This build has no IPFS record of the card files, so nothing can be created on Base, whatever is ticked.
  await expect($(page, 'cwBlockBox')).toContainText(BLOCKED);
  await expect($(page, 'cwBlockBox')).toContainText('built before the card files were put on IPFS');
  await $(page, 'cwMainnetOk').check();
  await expect($(page, 'cwSend')).toBeDisabled();
  await $(page, 'cwSend').dispatchEvent('click');
  await page.waitForTimeout(300);
  expect(await prompts(page)).toEqual([]);
});

test('k. the expected owner: the field starts with it, and another wallet or owner is warned about before anything is sent', async ({ page, who }) => {
  await openPanel(page, who.deployer);
  await expect($(page, 'cwOwner')).toHaveValue(getAddress(who.owner));
  await expect($(page, 'cwNotOwner')).toBeHidden();
  await pickNetwork(page, 'Anvil');
  // An emptied owner field gets the expected owner back on connect, never the connected (other) wallet.
  await $(page, 'cwOwner').fill('');
  await connect(page, who.deployer);
  await expect($(page, 'cwOwner')).toHaveValue(getAddress(who.owner));
  await expect($(page, 'cwNotOwner')).toBeVisible();
  await expect($(page, 'cwNotOwner')).toContainText(`This is not the owner wallet this site expects (${getAddress(who.owner)})`);
  // Owner changed to the connected wallet: both the wallet and the owner are not the expected one.
  await fill(page, { owner: getAddress(who.deployer) });
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwOwnerWarnList').locator('li')).toHaveCount(2);
  await expect($(page, 'cwOwnerWarnList')).toContainText(`The connected wallet ${getAddress(who.deployer)} ${NOT_EXPECTED}`);
  await expect($(page, 'cwOwnerWarnList')).toContainText(`The owner ${getAddress(who.deployer)} ${NOT_EXPECTED}`);
  await expect($(page, 'cwWarnBox')).toBeHidden();
  await expect($(page, 'cwSend')).toBeDisabled();
  await $(page, 'cwSend').dispatchEvent('click');
  await page.waitForTimeout(300);
  expect(await prompts(page)).toEqual([]);
  expect((await wallet(page)).sent).toHaveLength(0);

  // The expected wallet connects: the note goes away and so do the warnings.
  await setWallet(page, { account: who.owner });
  await page.evaluate((a) => window.__mockWallet.emit('accountsChanged', [a]), who.owner);
  await expect($(page, 'cwAccount')).toHaveText(`Connected: ${getAddress(who.owner)}`);
  await expect($(page, 'cwNotOwner')).toBeHidden();
  await expect($(page, 'cwForm')).toBeVisible();
  await fill(page, { owner: getAddress(who.owner) });
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwReview')).toBeVisible();
  await expect($(page, 'cwWarnBox')).toBeHidden();
  await expect($(page, 'cwOwnerBox')).toBeHidden();
  await expect($(page, 'cwSend')).toBeEnabled();
});

test('k. an ipfs card files address is checked through the gateways, and the machine points at it', async ({ page, problems, who }) => {
  // The build with the IPFS record: the address starts as the uploaded folder and every copy is compared byte for byte.
  await openPanel(page, who.owner, {}, DEPLOY_IPFS_URL);
  const seen = await fixtureGateways(page);
  const { provenance } = fixtureRecord();
  await expect($(page, 'cwProv')).toHaveText(provenance);
  await pickNetwork(page, 'Anvil');
  await connect(page, who.owner);
  const base = `ipfs://${META_CID}/`;
  await expect($(page, 'cwBase')).toHaveValue(base);
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwReview')).toBeVisible();
  await expect(summary(page, 'Card files address')).toContainText(`${base}1.json`);
  // Everything loads through every gateway as the uploaded bytes and card 1's picture is on IPFS: no warnings.
  await expect($(page, 'cwWarnBox')).toBeHidden();
  await expect($(page, 'cwBlockBox')).toBeHidden();
  await expect($(page, 'cwIpfsNotes')).toContainText(`${base}collection.json: the uploaded bytes (sha256 checked) through ${N} of ${N} public IPFS gateways`);
  await expect($(page, 'cwIpfsNotes')).toContainText(`${base}1.json: the uploaded bytes (sha256 checked) through ${N} of ${N}`);
  await expect($(page, 'cwIpfsNotes')).toContainText(`ipfs://${IMG_CID}/001.png: the uploaded bytes (sha256 checked) through ${N} of ${N}`);
  await expect($(page, 'cwIpfsNotes')).not.toContainText('A second gateway is nice to have');
  for (const host of GATEWAYS) {
    for (const path of [`${META_CID}/collection.json`, `${META_CID}/1.json`, `${IMG_CID}/001.png`]) expect(seen, `${host} ${path}`).toContain(`${host}/ipfs/${path}`);
  }
  await $(page, 'cwSend').click();
  await expect($(page, 'cwDone')).toContainText('Everything matches what you saw before sending.', { timeout: 30_000 });
  const address = getAddress(await $(page, 'cwAddress').innerText());
  expect(await readAt(address, 'contractURI')).toBe(`${base}collection.json`);
  // The fingerprint on chain is the one recorded for the uploaded card files.
  expect(await readAt(address, 'PROVENANCE')).toBe(provenance);
  await expect($(page, 'cwChecks')).toContainText(base);
  expect(problems).toEqual([]);
});

test('k. ipfs card files that open on one gateway only, or a picture that is not on IPFS, need a tick', async ({ page, who }) => {
  await openPanel(page, who.owner);
  await ipfsGateways(page, { up: ['gateway.pinata.cloud'] });
  await pickNetwork(page, 'Anvil');
  await connect(page, who.owner);
  await fill(page, { baseUri: `ipfs://${META_CID}/` });
  await $(page, 'cwCheck').click();
  // This build has no IPFS record, so an answer cannot be checked byte for byte: one gateway is not enough without a tick.
  await expect($(page, 'cwWarnBox')).toContainText(`could open ipfs://${META_CID}/collection.json through 1 and ipfs://${META_CID}/1.json through 1 of ${N} public IPFS gateways`);
  await expect($(page, 'cwWarnBox')).toContainText("Card 1's picture");
  await expect($(page, 'cwWarnBox')).toContainText(`opened through 1 of ${N}`);
  await expect($(page, 'cwIpfsNotes')).toHaveCount(0);
  await expect($(page, 'cwSend')).toBeDisabled();
  await $(page, 'cwSend').dispatchEvent('click');
  await page.waitForTimeout(300);
  expect(await prompts(page)).toEqual([]);
  await $(page, 'cwWarnOk').check();
  await expect($(page, 'cwSend')).toBeEnabled();

  // All gateways up, but card 1's picture is a web address, not IPFS.
  await $(page, 'cwEdit').click();
  await page.unroute(GATEWAY_ROUTE);
  await ipfsGateways(page, { image: 'https://splatz.example/img/001.png' });
  await $(page, 'cwCheck').click();
  // This build has no IPFS record, which is a warning of its own, and the picture is the other one.
  await expect($(page, 'cwWarnList').locator('li')).toHaveCount(2);
  await expect($(page, 'cwWarnBox')).toContainText('built without the IPFS record of the card files');
  await expect($(page, 'cwWarnBox')).toContainText("Card 1's picture is https://splatz.example/img/001.png, not an ipfs:// link");
  await expect($(page, 'cwSend')).toBeDisabled();
  expect(await prompts(page)).toEqual([]);
});

test('k. an ipfs address on a build with no IPFS record is a warning on a test network, and refused on Base', async ({ page, who }) => {
  await openPanel(page, who.owner);
  await ipfsGateways(page);
  await pickNetwork(page, 'Anvil');
  await connect(page, who.owner);
  await fill(page, { baseUri: `ipfs://${META_CID}/` });
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwWarnList').locator('li')).toHaveCount(1);
  await expect($(page, 'cwWarnBox')).toContainText(`built without the IPFS record of the card files (assets/ipfs.json), so this page cannot tell whether ipfs://${META_CID}/ holds`);
  await expect($(page, 'cwSend')).toBeDisabled();

  await $(page, 'cwEdit').click();
  await pickNetwork(page, 'Base, the real launch');
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwBlockBox')).toContainText('built before the card files were put on IPFS');
  await $(page, 'cwMainnetOk').check();
  await expect($(page, 'cwSend')).toBeDisabled();
  expect(await prompts(page)).toEqual([]);
});

test('k. a gateway serving other bytes than the uploaded files stops everything, on Base and on a test network', async ({ page, who }) => {
  await openPanel(page, who.owner, {}, DEPLOY_IPFS_URL);
  // Every other gateway serves the uploaded 1.json; one serves something else. Good copies elsewhere do not excuse it.
  await fixtureGateways(page, { corrupt: [['dweb.link', '1.json']] });
  await connect(page, who.owner);
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwBlockBox')).toContainText('that is not the file that was uploaded (its sha256 is different)');
  await $(page, 'cwMainnetOk').check();
  await expect($(page, 'cwSend')).toBeDisabled();

  await $(page, 'cwEdit').click();
  await page.unroute(GATEWAY_ROUTE);
  await fixtureGateways(page, { corrupt: [['ipfs.io', '001.png']] });
  await pickNetwork(page, 'Anvil');
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwBlockBox')).toContainText('a card 1 picture');
  await expect($(page, 'cwBlockBox')).toContainText('not the picture that was uploaded');
  await expect($(page, 'cwWarnBox')).toBeHidden();
  await expect($(page, 'cwSend')).toBeDisabled();
  await $(page, 'cwSend').dispatchEvent('click');
  await page.waitForTimeout(300);
  expect(await prompts(page)).toEqual([]);
});

test('k. on Base, card files that come through no gateway stop it, and one gateway with the uploaded bytes is enough', async ({ page, who }) => {
  test.setTimeout(90_000);
  await openPanel(page, who.owner, {}, DEPLOY_IPFS_URL);
  await fixtureGateways(page, { up: [] });
  await connect(page, who.owner);
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwBlockBox')).toContainText(`could open ipfs://${META_CID}/collection.json through 0 and ipfs://${META_CID}/1.json through 0 of ${N}`);
  await expect($(page, 'cwBlockBox')).toContainText('At least one gateway must give exactly the uploaded bytes');
  await expect($(page, 'cwBlockBox')).toContainText('wait a few minutes');
  await $(page, 'cwMainnetOk').check();
  await expect($(page, 'cwSend')).toBeDisabled();

  // Regression: every other gateway rate limits this browser (429) and only one serves the files. Those are
  // exactly the uploaded bytes, so nothing is blocked and there is nothing to tick; the count is shown.
  await $(page, 'cwEdit').click();
  await page.unroute(GATEWAY_ROUTE);
  await fixtureGateways(page, { up: ['gateway.pinata.cloud'], downStatus: 429 });
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwReview')).toBeVisible();
  await expect($(page, 'cwIpfsNotes')).toContainText(`ipfs://${META_CID}/1.json: the uploaded bytes (sha256 checked) through 1 of ${N} public IPFS gateways (gateway.pinata.cloud)`);
  await expect($(page, 'cwIpfsNotes')).toContainText(`ipfs://${IMG_CID}/001.png: the uploaded bytes (sha256 checked) through 1 of ${N}`);
  await expect($(page, 'cwIpfsNotes')).toContainText('A second gateway is nice to have, not needed.');
  await expect($(page, 'cwBlockBox')).toBeHidden();
  await expect($(page, 'cwWarnBox')).toBeHidden();
  await expect($(page, 'cwSend')).toBeDisabled();
  await $(page, 'cwMainnetOk').check();
  await expect($(page, 'cwSend')).toBeEnabled();

  // Two gateways that are not first in the list: shown, and still nothing to tick.
  await $(page, 'cwEdit').click();
  await page.unroute(GATEWAY_ROUTE);
  await fixtureGateways(page, { up: [GATEWAYS[3], GATEWAYS[5]] });
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwIpfsNotes')).toContainText(`through 2 of ${N} public IPFS gateways (${GATEWAYS[3]}, ${GATEWAYS[5]})`);
  await expect($(page, 'cwIpfsNotes')).not.toContainText('A second gateway is nice to have');
  await expect($(page, 'cwBlockBox')).toBeHidden();
  await expect($(page, 'cwWarnBox')).toBeHidden();

  // The card files come through, but card 1's picture through no gateway: that stops it on Base too.
  await $(page, 'cwEdit').click();
  await page.unroute(GATEWAY_ROUTE);
  await fixtureGateways(page, { missing: ['001.png'] });
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwBlockBox')).toContainText(`Card 1's picture (ipfs://${IMG_CID}/001.png) came through none of the ${N} public IPFS gateways`);
  await $(page, 'cwMainnetOk').check();
  await expect($(page, 'cwSend')).toBeDisabled();
  expect(await prompts(page)).toEqual([]);
});

test('k. on Base, only the uploaded IPFS folder is accepted as the card files address', async ({ page, who }) => {
  await openPanel(page, who.owner, {}, DEPLOY_IPFS_URL);
  await fixtureGateways(page);
  await connect(page, who.owner);
  for (const [baseUri, message] of [
    ['ipfs://QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG/', 'is not the one this site was built with. On Base it must be'],
    [BASE_URI, `On Base the card files address must be the uploaded IPFS folder, ipfs://${META_CID}/`],
  ]) {
    await fill(page, { baseUri });
    await $(page, 'cwCheck').click();
    await expect($(page, 'cwBlockBox'), baseUri).toContainText(message);
    await $(page, 'cwMainnetOk').check();
    await expect($(page, 'cwSend')).toBeDisabled();
    await $(page, 'cwEdit').click();
  }
  expect(await prompts(page)).toEqual([]);
});
