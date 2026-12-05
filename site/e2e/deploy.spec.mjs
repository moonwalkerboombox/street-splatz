// "Create the machine" on the owner page, against a real anvil chain.
// It uses the test build of the owner page (no contract address, an https site address, anvil allowed).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeFunctionData, getAddress, numberToHex, parseEther, zeroAddress } from 'viem';
import { abi } from '../src/abi.js';
import { client, rpc } from './chain.mjs';
import { addWallet, expect, setWallet, test, wallet } from './fixtures.mjs';
import { DEPLOY_SITE_URL, DEPLOY_URL, LIVE_URL, MAINNET_URL, PREVIEW_URL, RPC_URL } from './ports.mjs';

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
}
const nonce = async (address) => Number(await rpc('eth_getTransactionCount', [address, 'latest']));

async function openPanel(page, account, options) {
  if (account) await addWallet(page, account, options);
  await offline(page);
  await page.goto(`${DEPLOY_URL}/admin`);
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
  await expect($(page, 'cwPrice')).toHaveValue('0.0003');
  await expect($(page, 'cwProv')).toHaveText(PROVENANCE);
  await expect(page.locator('#cwNets input')).toHaveCount(3);

  await pickNetwork(page, 'Anvil');
  await connect(page, who.deployer);
  // The owner starts as the connected wallet and can be changed. Lower case comes back checksummed.
  await expect($(page, 'cwOwner')).toHaveValue(getAddress(who.deployer));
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
  expect(await prompts(page)).toEqual([]);
  await page.screenshot({ path: join(SHOTS, 'deploy-review.png'), fullPage: true });

  await $(page, 'cwSend').click();
  await expect($(page, 'cwDone')).toBeVisible({ timeout: 30_000 });
  const address = getAddress(await $(page, 'cwAddress').innerText());
  expect((await wallet(page)).sent).toHaveLength(1);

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
  // A price other than 0.0003 also gives the setting that keeps the "about 50 cents" note.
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
  await expect($(page, 'cwSend')).toBeEnabled();
  expect((await wallet(page)).sent).toHaveLength(0);
});

test('k. every check refuses bad input before the wallet is asked anything', async ({ page, who }) => {
  await openPanel(page, who.owner);
  const good = { owner: getAddress(who.owner), baseUri: BASE_URI, price: '0.0003' };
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
    [{ baseUri: 'http://splatz.example/meta/' }, 'must start with https://'],
    [{ baseUri: 'ipfs://bafy/meta/' }, 'must start with https://'],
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
  await openPanel(page, who.owner);
  await pickNetwork(page, 'Base, the real launch');
  await connect(page, who.owner);
  await $(page, 'cwCheck').click();
  await expect(summary(page, 'Network')).toHaveText('Base, the real launch');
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
  await $(page, 'cwSend').click();
  await expect($(page, 'cwStatus')).toContainText('This wallet does not have enough ETH on Anvil to pay the network fee. Nothing was sent.');
  expect((await wallet(page)).requests).not.toContain('eth_sendTransaction');

  // Some ETH, but not enough for the fee: the wallet turns it down and the page explains.
  await rpc('anvil_setBalance', [who.stranger, numberToHex(1000n)]);
  await $(page, 'cwSend').click();
  await expect($(page, 'cwStatus')).toContainText('does not have enough ETH');
  expect((await wallet(page)).sent).toHaveLength(0);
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
  await expect(page.locator('#cwNets label')).toHaveText(['Base Sepolia, the free rehearsal', 'Base, the real launch']);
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
  await expect(page.locator('#cwNets label')).toHaveText(['Base Sepolia, the free rehearsal', 'Base, the real launch']);
  await expect(page.locator('#cwNets input').first()).toBeChecked();
  // The card files address built from it is refused too.
  await expect($(page, 'cwBase')).toHaveValue(`${LIVE_URL}/meta/`);
  await $(page, 'cwOwner').fill('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwErrors')).toContainText('must start with https://');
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
  await openPanel(page, who.deployer);
  await pickNetwork(page, 'Anvil');
  await connect(page, who.deployer);
  // The machine from the deploy script is a contract, not a wallet.
  await fill(page, { owner: chain.address, baseUri: 'https://cards.invalid/files/' });
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwWarnBox')).toContainText('The owner address is a contract on Anvil');
  await expect($(page, 'cwWarnBox')).toContainText('ends in /files/ and not in /meta/');
  await expect($(page, 'cwWarnBox')).toContainText('but this site was built for https://splatz.example');
  await expect($(page, 'cwWarnBox')).toContainText('could not open the card files');
  await expect($(page, 'cwSend')).toBeDisabled();
  await $(page, 'cwSend').dispatchEvent('click');
  await page.waitForTimeout(300);
  expect(await prompts(page)).toEqual([]);
  await $(page, 'cwWarnOk').check();
  await expect($(page, 'cwSend')).toBeEnabled();

  // Card files that load, on this site, with the owner's own wallet: no warnings at all.
  await $(page, 'cwEdit').click();
  await fill(page, { owner: getAddress(who.deployer), baseUri: BASE_URI });
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwReview')).toBeVisible();
  await expect($(page, 'cwWarnBox')).toBeHidden();
  await expect($(page, 'cwSend')).toBeEnabled();
  expect(await prompts(page)).toEqual([]);
});

test('k. on Base, an owner other than the connected wallet must be typed back', async ({ page, who }) => {
  await openPanel(page, who.deployer);
  await pickNetwork(page, 'Base, the real launch');
  await connect(page, who.deployer);
  await fill(page, { owner: getAddress(who.owner) });
  await $(page, 'cwCheck').click();
  await expect($(page, 'cwRetypeBox')).toBeVisible();
  // This test cannot reach Base, so the owner check could not run and says so.
  await expect($(page, 'cwWarnBox')).toContainText('could not check the owner address on Base');
  await $(page, 'cwWarnOk').check();
  await $(page, 'cwMainnetOk').check();
  await expect($(page, 'cwSend')).toBeDisabled();
  await $(page, 'cwRetype').fill('0000');
  await expect($(page, 'cwSend')).toBeDisabled();
  await $(page, 'cwRetype').fill(getAddress(who.owner).slice(-4).toLowerCase());
  await expect($(page, 'cwSend')).toBeEnabled();
  expect(await prompts(page)).toEqual([]);
});
