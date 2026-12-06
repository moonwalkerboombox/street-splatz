// "Create the machine" on the owner page. The owner creates the SplatzMachine contract from the wallet
// they already use, on Base (recommended) or on the optional Base Sepolia test network. Their key stays in the wallet.
// The checks live in create-checks.js. Nothing goes to the wallet until they pass.
//
// Once a creation request has been sent, this browser remembers it per network. Until the owner has seen
// that request through (or ticks a box saying they want another machine), the page will not send a second one.
import {
  BaseError, ChainMismatchError, TransactionReceiptNotFoundError, createPublicClient, createWalletClient, custom,
  concat, encodeAbiParameters, encodeDeployData, formatEther, getAddress, getContractAddress, http, toHex,
} from 'viem';
import { abi } from './abi.js';
import { errorKind } from './chain.js';
import * as wallet from './wallet.js';
import { $, h } from './ui.js';
import {
  allowAnvilDeploy, buildIpfs, buildProvenance, buildSiteUrl, chainInfo, chains, contractAddress, expectedOwner, rpcOverride, viemChain,
} from './config.js';
import {
  DEFAULT_PRICE_ETH, IPFS_GATEWAYS, baseUriWarnings, cardImageCid, checkBaseUri, checkOwner, checkPrice, checkProvenance,
  countGateways, defaultBaseUri, gatewayFinding, ipfsCidOf, launchBlocks, ownerWarnings, siteUrlProblem,
} from './create-checks.js';

export * from './create-checks.js';

// The machine is created through the standard public CREATE2 factory (the same address on Base, Base Sepolia and
// Anvil) rather than by a contract creation transaction. Smart wallets, such as a Coinbase Wallet upgraded with
// EIP-7702, cannot send a contract creation transaction, but any wallet can call a contract. The owner is passed to
// the constructor, so the factory never owns anything. The address is known before sending, which also lets the
// page check for the machine itself rather than trust the receipt.
export const CREATE2_FACTORY = '0x4e59b44847b379578588920cA78FbF26c0B4956C';
const FACTORY_NETWORKS = ['base', 'baseSepolia'];
// How long to wait between looks for the new machine's code. Tests shorten it.
const codePollMs = Number(globalThis.__codePollMs) || 2000;
const randomSalt = () => toHex(crypto.getRandomValues(new Uint8Array(32)));
const hasCode = (code) => !!code && code !== '0x';

// The networks the owner can pick. Base comes first and is picked unless a request on another network is
// still open. Base Sepolia stays as an optional free test. Anvil only exists in the automated test build.
export const NETWORKS = {
  base: { ...chains.base, key: 'base', what: 'Base, the real launch (recommended)', mainnet: true },
  baseSepolia: { ...chains.baseSepolia, key: 'baseSepolia', what: 'Base Sepolia, an optional free test', mainnet: false },
  ...(allowAnvilDeploy ? { anvil: { ...chains.anvil, rpc: rpcOverride || chains.anvil.rpc, key: 'anvil', what: 'Anvil, the local test chain', mainnet: false } } : {}),
};
const FAUCET = 'https://portal.cdp.coinbase.com/products/faucet';
// The compiler Blockscout must use, as its list shows it. The same as contracts/foundry.toml.
export const COMPILER = 'v0.8.28+commit.7893614a';
// How long to wait for the network to confirm. The local test chain is quick, so its tests can reach the "not yet" path.
const receiptTimeout = (net) => (net.key === 'anvil' ? 6_000 : 180_000);

export function checkAll(input) {
  const errors = [];
  const values = {};
  const net = NETWORKS[input.network];
  if (!net) errors.push({ field: 'network', message: 'Pick a network.' });
  else values.network = net;
  for (const [field, fn] of [['owner', checkOwner], ['baseUri', checkBaseUri], ['price', checkPrice], ['provenance', checkProvenance]]) {
    const r = fn(input[field]);
    if (r.error) errors.push({ field, message: r.error });
    else values[field] = r.value;
  }
  return { values, errors };
}

// ---------- what this browser remembers ----------

// One record per network: { network, status, hash?, address?, from?, values?, at }.
// status: 'asked' (the wallet was asked and never answered), 'sent' (a hash, not confirmed yet),
// 'created' (confirmed, not read back yet) or 'checked' (read back and shown).
const STORE = 'splatz.create.records';
// A copy in memory keeps the lock for this visit when the browser blocks site storage.
let memory = {};
const loadAll = () => { try { const raw = localStorage.getItem(STORE); if (raw === null) return { ...memory }; return (memory = JSON.parse(raw) || {}); } catch { return { ...memory }; } };
const saveAll = (all) => { memory = all; try { localStorage.setItem(STORE, JSON.stringify(all)); } catch { /* private window */ } };
const recordFor = (key) => (key ? loadAll()[key] || null : null);
const saveRecord = (rec) => { const all = loadAll(); all[rec.network] = { ...rec, at: Date.now() }; saveAll(all); };
const forgetRecord = (key) => { const all = loadAll(); delete all[key]; saveAll(all); };
const encodeValues = (v) => ({ owner: v.owner, baseUri: v.baseUri, price: String(v.price), provenance: v.provenance });
const decodeValues = (net, v) => (v ? { network: net, owner: v.owner, baseUri: v.baseUri, price: BigInt(v.price), provenance: v.provenance } : null);

// ---------- the panel ----------

// The review sorts what it found three ways: blocks (nothing can be sent), owner warnings (the owner must type the
// last 4 characters of the owner address) and warnings (a tick). One tick never clears an owner or folder problem.
const C = { session: null, reviewed: null, blocks: [], ownerWarnings: [], warnings: [], checking: false, busy: false, done: false };

const link = (url, text) => h('a', { href: url, target: '_blank', rel: 'noopener' }, text);
const txLink = (net, hash) => (hash && net.explorer ? link(`${net.explorer}/tx/${hash}`, `View it on ${net.explorerName}`) : null);
const selectedNet = () => NETWORKS[document.querySelector('input[name="cwNet"]:checked')?.value];
const readInput = () => ({
  network: document.querySelector('input[name="cwNet"]:checked')?.value,
  owner: $('cwOwner').value,
  baseUri: $('cwBase').value,
  price: $('cwPrice').value,
  provenance: buildProvenance,
});
const readerFor = (net, timeout = 15_000) => createPublicClient({
  chain: viemChain(net), transport: http(net.rpc, { timeout, retryCount: 2 }), pollingInterval: net.key === 'anvil' ? 250 : 2_000,
});
const ownerIsSender = (values) => !!C.session && values?.owner === C.session.account;
// The owner address must be typed back when the owner wallet is not the expected one or not the connected one
// (on Base), or the connected wallet is not the expected one.
const needsRetype = (values, net) => !!values && (C.ownerWarnings.length > 0 || (!!net?.mainnet && !ownerIsSender(values)));

function status(kind, text, ...extra) {
  const parts = extra.filter(Boolean).flatMap((e) => [' ', e]);
  $('cwStatus').replaceChildren(h('p', { class: `create-msg ${kind}` }, text, ...parts));
}

function copyButton(text, label) {
  return h('button', {
    type: 'button', class: 'sbtn create-copy', 'aria-label': label,
    onclick: async (e) => {
      const b = e.currentTarget;
      try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; } catch { b.textContent = 'Select and copy'; }
      setTimeout(() => { b.textContent = 'Copy'; }, 2000);
    },
  }, 'Copy');
}

// Why Send is not allowed right now, or null.
function sendBlocker() {
  const net = selectedNet();
  const v = C.reviewed;
  if (C.busy || C.checking || C.done || !v || !net) return 'busy';
  if (!C.session) return 'Connect a wallet first. Nothing was sent.';
  if (recordFor(net.key) && !$('cwAnother').checked) return 'This browser already sent a request on this network. Read the note above. Nothing was sent.';
  if (C.blocks.length) return 'This machine cannot be created from this page as it is. Read the red box. Nothing was sent.';
  if (needsRetype(v, net) && $('cwRetype').value.trim().toLowerCase() !== v.owner.slice(-4).toLowerCase()) {
    return 'Type the last 4 characters of the owner address to confirm it. Nothing was sent.';
  }
  if (C.warnings.length && !$('cwWarnOk').checked) return 'Read the warnings and tick the box to go on. Nothing was sent.';
  if (net.mainnet && !$('cwMainnetOk').checked) return 'Tick the box to confirm. Nothing was sent.';
  return null;
}

function renderPrior(net) {
  const rec = recordFor(net?.key);
  $('cwPrior').hidden = !rec || C.done;
  if (!rec) return null;
  const L = net.label;
  const texts = {
    asked: [rec.planned
      ? `This browser asked your wallet to create a machine on ${L} and never heard back. The wallet may still have sent it. Select Check again to look for it, and look at your wallet's activity list before you send again.`
      : `This browser asked your wallet to create a machine on ${L} and never heard back. The wallet may still have sent it. Look at your wallet's activity list before you send again.`,
      'I checked my wallet: nothing was sent. Let me try again.'],
    sent: [`This browser sent a request to create a machine on ${L}, and it is not confirmed yet. Do not send another one. Select Check again, or follow the link.`,
      'I checked: that request did not create a machine, and I want to send a new one.'],
    created: [`A machine was created on ${L} at ${rec.address}, but this page has not finished checking it. Select Check again.`,
      'I want a second, separate machine anyway.'],
    checked: [`Your earlier machine on ${L} is at ${rec.address}. A new one would be a second, separate machine.`,
      `Create another, separate machine on ${L}.`],
  }[rec.status] || [`This browser sent a request on ${L} before.`, 'I want to send a new one.'];
  const where = rec.hash ? txLink(net, rec.hash)
    : rec.from && net.explorer ? link(`${net.explorer}/address/${rec.from}`, `Your wallet on ${net.explorerName}`) : null;
  $('cwPriorText').replaceChildren(texts[0], ...(where ? [' ', where] : []));
  $('cwAnotherText').textContent = texts[1];
  $('cwRecheck').hidden = !((rec.hash || rec.planned) && ['asked', 'sent', 'created'].includes(rec.status));
  // The done screen (with the source code publishing details) can be shown again for a machine already checked.
  $('cwShowDone').hidden = !(rec.status === 'checked' && rec.address && rec.values);
  return rec;
}

function render() {
  const net = selectedNet();
  const rec = renderPrior(net);
  // A request that may still create a machine locks the form until the owner deals with it.
  const locked = !!rec && rec.status !== 'checked' && !$('cwAnother').checked;
  const v = C.reviewed;
  $('cwAccount').textContent = C.session ? `Connected: ${C.session.account}` : 'Not connected';
  // Said as soon as the wallet connects, and again on the review as a warning that needs a tick.
  const otherWallet = !!(C.session && expectedOwner && C.session.account !== expectedOwner);
  $('cwNotOwner').hidden = !otherWallet;
  if (otherWallet) $('cwNotOwner').textContent = `This is not the owner wallet this site expects (${expectedOwner}). Switch to that wallet in your wallet app before you create the machine.`;
  $('cwConnect').hidden = !!C.session;
  $('cwReview').hidden = !v || C.done || locked;
  $('cwForm').hidden = !!v || C.done || locked;
  $('cwCheck').disabled = C.checking || C.busy;
  $('cwNetSet').disabled = !!v || C.busy || C.done || C.checking;
  $('cwAnother').disabled = C.busy;
  $('cwRecheck').disabled = C.busy;
  $('cwShowDone').disabled = C.busy;
  $('cwMainnet').hidden = !(v && net?.mainnet);
  $('cwBlockBox').hidden = !(v && C.blocks.length);
  $('cwOwnerBox').hidden = !needsRetype(v, net);
  $('cwOwnerWarnList').hidden = !C.ownerWarnings.length;
  $('cwWarnBox').hidden = !(v && C.warnings.length);
  $('cwSend').disabled = !!sendBlocker();
  $('cwEdit').disabled = C.busy;
}

function showErrors(errors) {
  const box = $('cwErrors');
  box.replaceChildren(...errors.map((e) => h('li', null, e.message)));
  box.hidden = !errors.length;
  for (const [field, id] of [['owner', 'cwOwner'], ['baseUri', 'cwBase'], ['price', 'cwPrice']]) {
    $(id).setAttribute('aria-invalid', String(errors.some((e) => e.field === field)));
  }
}

async function connect() {
  const wallets = await wallet.discoverWallets();
  if (!wallets.length) return status('bad', 'No wallet found in this browser. Open this page in your wallet app, or add a wallet to this browser.');
  const use = async (w) => {
    $('cwWallets').replaceChildren();
    // Listen first, so an approval that lands after the request call gives up still connects.
    if (!listening.has(w.provider)) listening.add(w.provider), w.provider.on?.('accountsChanged', ([next] = []) => {
      setSession(w.provider, next || null);
      if (next) status('ok', `Connected ${wallet.shortAddress(next)}.`);
      render();
    });
    try {
      const [account] = await w.provider.request({ method: 'eth_requestAccounts' });
      if (!account) throw new Error('no account');
      setSession(w.provider, account);
      status('ok', `Connected ${wallet.shortAddress(account)}.`);
    } catch (err) {
      console.warn(err);
      // Some wallets close their approval window and report a refusal even after the owner approved.
      // Ask quietly whether the site is connected anyway before showing an error.
      const [already] = (await w.provider.request({ method: 'eth_accounts' }).catch(() => null)) || [];
      if (already) {
        setSession(w.provider, already);
        status('ok', `Connected ${wallet.shortAddress(already)}.`);
      } else {
        const detail = `(Wallet said ${err?.code ?? 'no code'}: ${String(err?.shortMessage || err?.message || err).slice(0, 160)})`;
        status('bad', errorKind(err) === 'rejected'
          ? 'The wallet reported the request as closed. Nothing was sent. Unlock the wallet, then try again.'
          : 'The wallet did not connect. Try again.', detail);
      }
    }
    render();
  };
  if (wallets.length === 1) return use(wallets[0]);
  $('cwWallets').replaceChildren(...wallets.map((w) => h('button', { type: 'button', class: 'wopt', onclick: () => use(w) },
    w.icon ? h('img', { src: w.icon, alt: '', width: 32, height: 32 }) : null, h('span', null, w.name))));
}

const listening = new WeakSet();

function setSession(provider, account) {
  C.session = account ? { provider, account: getAddress(account) } : null;
  // The owner field starts with the expected owner. Connecting a wallet never puts that wallet in it: an empty
  // field gets the expected owner back (or the connected wallet only if this build expects no owner at all).
  const box = $('cwOwner');
  if (C.session && !box.value.trim()) box.value = expectedOwner || C.session.account;
  if (C.reviewed) { C.reviewed = null; } // a different wallet means checking the details again
  render();
}

// Fetches one card file. True when it loads as JSON (and, for a card, its picture is on the same site).
async function loads(url, origin) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8_000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) return false;
    const json = await res.json();
    if (!json || typeof json !== 'object') return false;
    return origin ? typeof json.image === 'string' && json.image.startsWith(`${origin}/`) : true;
  } catch { return false; } finally { clearTimeout(timer); }
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
// One file through one gateway: { ok, bytes, sha256 }. A busy gateway (429, 5xx, no answer) gets two more tries,
// unless it said to wait longer than a few seconds.
async function fetchFile(url, { tries = 3, timeoutMs = 15_000 } = {}) {
  for (let i = 1; ; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let retry = true;
    try {
      const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
      if (res.ok) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        let sha256 = null;
        try { sha256 = hex(await crypto.subtle.digest('SHA-256', bytes)); } catch { /* no hashing outside https */ }
        return { ok: true, bytes, sha256 };
      }
      // A gateway that asks to wait longer than a few seconds (Retry-After) is not asked again now.
      const after = Number(res.headers.get('retry-after'));
      retry = (res.status === 429 && !(after > 5)) || res.status >= 500;
    } catch { /* no answer */ } finally { clearTimeout(timer); }
    if (!retry || i >= tries) return { ok: false };
    await pause(600 * i);
  }
}
const asJson = (r) => {
  if (!r?.ok) return null;
  try { const j = JSON.parse(new TextDecoder().decode(r.bytes)); return j && typeof j === 'object' ? j : null; } catch { return null; }
};
const isPng = (r) => !!r?.ok && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => r.bytes[i] === b);

// Card files on IPFS: collection.json, card 1 and card 1's picture (an ipfs:// link to 001.png in the uploaded
// pictures folder) are fetched through every public gateway in IPFS_GATEWAYS, one request per gateway and file.
// When the build knows the uploaded files (assets/ipfs.json), every copy is compared with their sha256, and one
// gateway giving exactly those bytes proves the file is published and right: none stops it on Base, one is shown
// as a note, nothing to tick (a second is nice to have; busy public gateways answer 429). A gateway serving other
// bytes stops everything, on any network. The rule itself is gatewayFinding in create-checks.js.
const hostOf = (g) => new URL(g).host;
async function ipfsChecks(cid, mainnet) {
  const blocks = [];
  const warnings = [];
  const notes = [];
  const hardOnBase = (text) => (mainnet ? blocks : warnings).push(text);
  const known = buildIpfs.ready && cid === buildIpfs.metadataCid ? buildIpfs.sha256 || {} : null;
  const total = IPFS_GATEWAYS.length;
  const where = (path) => IPFS_GATEWAYS.map((g) => `${g}${cid}/${path}`);
  const [collections, cards] = await Promise.all(['collection.json', '1.json'].map((p) => Promise.all(where(p).map((u) => fetchFile(u)))));
  // With the uploaded sha256 known, any answer is compared byte for byte. Without, an answer must at least be JSON.
  const view = (list) => list.map((r) => ({ ok: known ? r.ok : !!asJson(r), sha256: r.sha256 }));
  const matchedOn = (list, expected, accept) => IPFS_GATEWAYS.filter((g, i) => accept(list[i]) && (!expected || list[i].sha256 === expected)).map(hostOf);
  const coll = countGateways(view(collections), known?.collection);
  const card = countGateways(view(cards), known?.card1);
  const verified = !!known;
  const levels = [gatewayFinding(coll, { verified, mainnet }), gatewayFinding(card, { verified, mainnet })];
  if (coll.different || card.different) {
    blocks.push(`A public IPFS gateway served ${coll.different ? 'a collection.json' : 'a 1.json'} from ipfs://${cid}/ that is not the file that was uploaded (its sha256 is different). Do not create the machine. Send this to the assistant.`);
  }
  const counts = `This page could open ipfs://${cid}/collection.json through ${coll.match} and ipfs://${cid}/1.json through ${card.match} of ${total} public IPFS gateways.`;
  if (verified) {
    const line = (name, list, expected) => {
      const hosts = matchedOn(view(list), expected, (r) => r.ok);
      return `${name}: the uploaded bytes (sha256 checked) through ${hosts.length} of ${total} public IPFS gateways${hosts.length ? ` (${hosts.join(', ')})` : ''}.`;
    };
    notes.push(line(`ipfs://${cid}/collection.json`, collections, known.collection), line(`ipfs://${cid}/1.json`, cards, known.card1));
    if (Math.min(coll.match, card.match) === 0 && !coll.different && !card.different) {
      hardOnBase(`${counts} At least one gateway must give exactly the uploaded bytes for each before the machine is created. Public gateways are sometimes busy: wait a few minutes, select Change details, then Check details again.`);
    }
  } else if (levels.includes('block') && !coll.different && !card.different) {
    blocks.push(`${counts} On Base at least one must work for each before the machine is created. Public gateways are sometimes busy: wait a few minutes, select Change details, then Check details again.`);
  } else if (levels.includes('warn')) {
    warnings.push(`${counts} Without the IPFS record of the upload this page cannot check the bytes, so it needs at least 2 for each. Open ${where('1.json')[0]} in a new tab and check it shows card details before you go on.`);
  }
  // Card 1's picture line, from copies that are the uploaded file (or any JSON copy when nothing is recorded).
  const good = cards.filter((r, i) => view(cards)[i].ok && (!known || r.sha256 === known.card1)).map(asJson).filter(Boolean);
  const images = [...new Set(good.map((c) => c.image))];
  if (!images.length) return { blocks, warnings, notes };
  const imageCid = images.length === 1 ? cardImageCid(images[0], 1) : null;
  if (!imageCid) {
    hardOnBase(`Card 1's picture is ${images.join(' or ')}, not an ipfs:// link to 001.png in an IPFS folder. Wallets and marketplaces would not show it.`);
    return { blocks, warnings, notes };
  }
  if (buildIpfs.imagesCid && imageCid !== buildIpfs.imagesCid) {
    hardOnBase(`Card 1's picture is in the IPFS folder ${imageCid}, not the picture folder this site was built with (${buildIpfs.imagesCid}).`);
  }
  const pictures = await Promise.all(IPFS_GATEWAYS.map((g) => fetchFile(`${g}${imageCid}/001.png`, { timeoutMs: 20_000 })));
  const picKnown = imageCid === buildIpfs.imagesCid ? known?.image1 : null;
  const picView = pictures.map((r) => ({ ok: isPng(r), sha256: r.sha256 }));
  const pic = countGateways(picView, picKnown);
  if (pic.different) blocks.push(`A public IPFS gateway served a card 1 picture from ipfs://${imageCid}/ that is not the picture that was uploaded (its sha256 is different). Do not create the machine. Send this to the assistant.`);
  const picLevel = gatewayFinding(pic, { verified: !!picKnown, mainnet });
  if (picKnown) {
    const hosts = matchedOn(picView, picKnown, (r) => r.ok);
    notes.push(`ipfs://${imageCid}/001.png: the uploaded bytes (sha256 checked) through ${hosts.length} of ${total} public IPFS gateways${hosts.length ? ` (${hosts.join(', ')})` : ''}.`);
    if (pic.match === 0 && !pic.different) {
      hardOnBase(`Card 1's picture (${images[0]}) came through none of the ${total} public IPFS gateways with the uploaded bytes. At least one must give exactly the uploaded picture before the machine is created. Wait a few minutes, select Change details, then Check details again.`);
    }
  } else if (picLevel === 'warn' || (picLevel === 'block' && !pic.different)) {
    warnings.push(`Card 1's picture (${images[0]}) opened through ${pic.match} of ${total} public IPFS gateways. Without the IPFS record of the upload it needs at least 2. Open ${IPFS_GATEWAYS[0]}${imageCid}/001.png in a new tab and check it shows the card.`);
  }
  if (verified && [...levels, picKnown ? picLevel : 'ok'].includes('note')) {
    notes.push('A file that came through one gateway only is fine: those are exactly the uploaded bytes, so it is published and right. A second gateway is nice to have, not needed.');
  }
  return { blocks, warnings, notes };
}

// Checks that need the network: is the owner a contract, and do the card files load.
async function findingsFor(values) {
  const net = values.network;
  const blocks = launchBlocks({ mainnet: net.mainnet, baseUri: values.baseUri, ipfs: buildIpfs, provenance: values.provenance });
  const owners = ownerWarnings({ owner: values.owner, account: C.session?.account, expected: expectedOwner });
  // On Base a wrong card files folder is a block (above), so it is not repeated as a warning.
  const warnings = net.mainnet ? [] : baseUriWarnings(values.baseUri, buildSiteUrl, buildIpfs);
  // What the gateway check found, shown on the review with nothing to tick.
  const notes = [];
  const cid = ipfsCidOf(values.baseUri);
  const origin = cid ? null : new URL(values.baseUri).origin;
  const jobs = [
    cid ? ipfsChecks(cid, net.mainnet).then((r) => { blocks.push(...r.blocks); warnings.push(...r.warnings); notes.push(...r.notes); })
      : Promise.all([loads(`${values.baseUri}collection.json`), loads(`${values.baseUri}1.json`, origin)]).then(([a, b]) => {
        if (!a || !b) {
          warnings.push(`This page could not open the card files at ${values.baseUri}collection.json and ${values.baseUri}1.json, or card 1's picture is not on ${origin}. Open both links in a new tab and check they show card details before you go on.`);
        }
      }),
  ];
  if (!ownerIsSender(values)) {
    jobs.push(readerFor(net, 8_000).getCode({ address: values.owner }).then((code) => {
      if (code && code !== '0x') {
        warnings.push(`The owner address is a contract on ${net.label}, not a plain wallet. Only go on if it is a multisig or smart wallet that you control. Otherwise nobody could ever open the sale or take out the money.`);
      }
    }, (err) => {
      console.warn(err);
      warnings.push(`This page could not check the owner address on ${net.label}. Make sure it is a wallet you control.`);
    }));
  }
  await Promise.all(jobs);
  return { blocks, owners, warnings, notes };
}

let reviewRun = 0;
async function review(e) {
  e?.preventDefault();
  if (C.busy || C.done || C.checking) return;
  const run = ++reviewRun;
  const { values, errors } = checkAll(readInput());
  showErrors(errors);
  if (errors.length) { status('bad', 'Fix the details marked above. Nothing was sent.'); return; }
  $('cwOwner').value = values.owner; // shown checksummed
  C.checking = true; render();
  status('wait', 'Checking the details. Nothing is sent.');
  let found;
  try { found = await findingsFor(values); } catch (err) {
    console.warn(err);
    found = { blocks: ['This page could not finish its checks. Select Change details, then Check details again.'], owners: [], warnings: [], notes: [] };
  }
  C.checking = false;
  if (run !== reviewRun) return;
  C.reviewed = values;
  C.blocks = found.blocks;
  C.ownerWarnings = found.owners;
  C.warnings = found.warnings;
  const net = values.network;
  const row = (dt, ...dd) => h('div', null, h('dt', null, dt), h('dd', null, ...dd));
  $('cwSummary').replaceChildren(
    row('Network', net.what),
    row('Sent from', C.session ? `${C.session.account}. This wallet pays the network fee.` : 'Connect a wallet first.'),
    row('Owner', values.owner, ownerIsSender(values) ? ' (the connected wallet)' : h('strong', null, ' (not the connected wallet)')),
    row('Card files address', values.baseUri, h('span', { class: 'create-note' }, `Card 1 will load from ${values.baseUri}1.json`)),
    row('Price', `${formatEther(values.price)} ETH a pull`, h('span', { class: 'create-note' }, `For developers: ${values.price} wei`)),
    row('Card fingerprint', values.provenance, h('span', { class: 'create-note' }, 'It can never change.')),
    row('Sale', 'Starts closed. Nobody can buy until you open it on this page.'),
    ...(found.notes?.length ? [h('div', { id: 'cwIpfsNotes' }, h('dt', null, 'IPFS check'), h('dd', null, ...found.notes.map((n) => h('span', { class: 'create-note' }, n))))] : []),
  );
  $('cwBlockList').replaceChildren(...C.blocks.map((w) => h('li', null, w)));
  $('cwOwnerWarnList').replaceChildren(...C.ownerWarnings.map((w) => h('li', null, w)));
  $('cwWarnList').replaceChildren(...C.warnings.map((w) => h('li', null, w)));
  $('cwWarnOk').checked = false;
  $('cwMainnetOk').checked = false;
  $('cwRetype').value = '';
  $('cwStatus').replaceChildren();
  render();
  $('cwReviewHead').focus?.();
}

function edit() {
  if (C.busy) return;
  C.reviewed = null;
  C.blocks = [];
  C.ownerWarnings = [];
  C.warnings = [];
  $('cwStatus').replaceChildren();
  render();
}

async function retry(fn, tries = 6) {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (err) { if (i >= tries) throw err; await pause(1_500); }
  }
}

function kindOf(err) {
  if (err?.kind) return err.kind;
  const has = (test) => test(err) || (err instanceof BaseError && !!err.walk((e) => e !== err && test(e)));
  if (has((e) => e instanceof ChainMismatchError) || has((e) => e?.code === 4901)) return 'network';
  if (has((e) => e?.code === 4100)) return 'unauthorized';
  return errorKind(err);
}

const switchHint = (L) => `In most wallets you tap the network name at the top and choose ${L}. If ${L} is not in the list, add it in the wallet's network settings.`;

async function send() {
  const blocker = sendBlocker();
  if (blocker) { if (blocker !== 'busy') status('bad', blocker); return; }
  // Check everything again from what is on screen, so nothing typed after the review slips through.
  const { values, errors } = checkAll(readInput());
  const same = (a, b) => JSON.stringify(a, (k, v) => (typeof v === 'bigint' ? String(v) : v)) === JSON.stringify(b, (k, v) => (typeof v === 'bigint' ? String(v) : v));
  if (errors.length || !same(values, C.reviewed)) {
    C.reviewed = null; showErrors(errors); render();
    return status('bad', 'The details changed. Check them again.');
  }
  const net = values.network;

  C.busy = true; render();
  const { provider, account } = C.session;
  const reader = readerFor(net);
  let hash;
  let asked = false;
  let prior = null;
  let sentOk = false;
  let appeared = false;
  let planned = null;
  let salt = null;
  try {
    status('wait', `Checking that your wallet is on ${net.label}. If it asks to switch, say yes.`);
    try {
      await wallet.ensureChain(provider, net);
    } catch (err) {
      console.warn(err);
      throw Object.assign(new Error('switch'), { kind: errorKind(err) === 'rejected' ? 'switchRejected' : 'network' });
    }

    let balance = null;
    try { balance = await reader.getBalance({ address: account }); } catch (err) { console.warn(err); }
    if (balance === 0n) throw Object.assign(new Error('empty'), { kind: 'funds' });

    const { bytecode } = await import('./bytecode.js');
    status('wait', 'Approve the request in your wallet. It shows a network fee and no other payment.');
    const walletClient = createWalletClient({ account, chain: viemChain(net), transport: custom(provider) });
    const initCode = encodeDeployData({ abi, bytecode, args: [values.owner, values.baseUri, values.price, values.provenance] });
    // Base and Base Sepolia always have the factory, so the page never reads it there and never sends the other
    // way, which smart wallets cannot do. Elsewhere only a network that answers with no code gets the plain way.
    let useFactory = FACTORY_NETWORKS.includes(net.key);
    if (!useFactory) {
      let factoryCode = null;
      try { factoryCode = await reader.getCode({ address: CREATE2_FACTORY }); } catch (err) { console.warn(err); }
      useFactory = factoryCode !== '0x' && factoryCode !== undefined;
    }
    prior = recordFor(net.key);
    asked = true;
    if (useFactory) {
      salt = randomSalt();
      planned = getContractAddress({ opcode: 'CREATE2', from: CREATE2_FACTORY, salt, bytecode: initCode });
      // Saved before the wallet is asked: if the page never hears back, it can still look for the machine there.
      // A record for this attempt locks the form again, whatever was ticked to allow it.
      saveRecord({ network: net.key, status: 'asked', from: account, planned, salt, values: encodeValues(values) });
      $('cwAnother').checked = false;
      hash = await walletClient.sendTransaction({ account, chain: viemChain(net), to: CREATE2_FACTORY, data: concat([salt, initCode]) });
    } else {
      // A network without the factory. Only a plain wallet can do this.
      hash = await walletClient.deployContract({
        abi, bytecode, account, chain: viemChain(net),
        args: [values.owner, values.baseUri, values.price, values.provenance],
      });
    }
    // From here on the page never sends another request for this network by itself.
    sentOk = true;
    saveRecord({ network: net.key, status: 'sent', hash, from: account, planned, salt, values: encodeValues(values) });
    $('cwAnother').checked = false;
    C.reviewed = null;
    status('wait', `Sent. Waiting for ${net.label} to confirm it. This usually takes a few seconds. Do not send it again.`, txLink(net, hash));

    let receipt;
    try {
      receipt = await reader.waitForTransactionReceipt({ hash, timeout: receiptTimeout(net) });
    } catch (cause) {
      // A smart wallet may hand back a hash that never confirms while its own transaction creates the machine.
      if (!(planned && await machineAt(reader, planned, null, 1))) throw Object.assign(new Error('lost'), { kind: 'lost', cause });
      // Found without the hash, so the hash proves nothing and is not kept or shown.
      hash = null;
      saveRecord({ ...recordFor(net.key), hash: null });
    }
    let address;
    if (!planned) {
      address = receipt.status === 'success' && receipt.contractAddress ? getAddress(receipt.contractAddress) : null;
      if (!address) throw Object.assign(new Error('reverted'), { kind: 'reverted' });
    } else if (!receipt) {
      address = getAddress(planned);
    } else {
      // Through the factory, only code at the planned address decides it. Its absence is final only when the
      // confirmed transaction is this very request (to the factory, with this salt) and it failed.
      const found = await machineAt(reader, planned, receipt.blockNumber);
      if (found === null) throw Object.assign(new Error('unreachable'), { kind: 'unreachable' });
      if (found) address = getAddress(planned);
      else if (receipt.status !== 'success' && await isOurRequest(reader, hash, salt)) throw Object.assign(new Error('reverted'), { kind: 'reverted' });
      else throw Object.assign(new Error('notyet'), { kind: 'notyet' });
    }
    saveRecord({ ...recordFor(net.key), status: 'created', address });
    await finish(net, values, hash, address);
  } catch (err) {
    console.warn(err);
    const kind = kindOf(err);
    const L = net.label;
    if (kind === 'reverted') {
      // Nothing was created, so the same details may be sent again. A machine this browser knew of before stays known.
      if (prior && (prior.status === 'created' || prior.status === 'checked')) saveRecord(prior); else forgetRecord(net.key);
      C.reviewed = values;
    } else if (!sentOk && asked && ['rejected', 'funds', 'network', 'unauthorized'].includes(kind)) {
      // The wallet said no, so nothing should have gone out. Some wallets say no after sending, so look once.
      if (planned && await machineAt(readerFor(net), planned, null, 1)) {
        appeared = true;
        $('cwAnother').checked = false;
        C.reviewed = null;
      } else if (prior) saveRecord(prior); else forgetRecord(net.key);
    } else if (!sentOk && asked) {
      // The wallet was asked and the page never heard back. Some wallets send anyway.
      saveRecord({ network: net.key, status: 'asked', from: account, planned, salt, values: encodeValues(values) });
      $('cwAnother').checked = false;
      C.reviewed = null;
    }
    const msg = {
      rejected: 'You closed the wallet request. Nothing was sent. You can try again.',
      switchRejected: `Your wallet did not switch to ${L}. Nothing was sent. Switch it to ${L} and try again. ${switchHint(L)}`,
      network: `Your wallet is not on ${L} and could not switch. Nothing was sent. Switch it to ${L} in the wallet and try again. ${switchHint(L)}`,
      unauthorized: 'Your wallet did not let this page use that account. Nothing was sent. Connect again and try again.',
      funds: net.mainnet
        ? `This wallet does not have enough ETH on ${L} to pay the network fee. Nothing was sent. Add a little ETH on ${L} (about $2 is plenty) and try again.`
        : `This wallet does not have enough ETH on ${L} to pay the network fee. Nothing was sent. Get free test ETH from a ${L} faucet (0.01 is plenty) and try again.`,
      reverted: 'The network turned the request down, so no machine was created. The network fee for trying is spent. Check the details and try again.',
      lost: `The request was sent, but ${L} has not confirmed it yet. Do not send it again. Select Check again in a minute, or use the link.`,
      unreachable: `The request was sent, but this page could not reach ${L} to look for the machine. Do not send it again. Select Check again in a minute.`,
      notyet: `Your wallet sent a transaction, but the machine is not on ${L} yet. Do not send it again. Select Check again in a minute.`,
      unread: `The machine was created at ${err.address}, but this page could not read it back. Do not send it again. Select Check again in a minute.`,
    }[kind] || (hash
      ? 'Something went wrong after sending. Do not send it again. Select Check again, or use the link.'
      : 'That did not go through. Look at your wallet\'s activity list before you try again. If it shows a recent request from this page, do not send another.');
    if (appeared) {
      status('bad', `Your wallet reported the request as closed, but a machine has appeared on ${L}. Do not send another. Select Check again.`);
      C.busy = false;
      render();
      return;
    }
    const faucet = kind === 'funds' && !net.mainnet && net.key === 'baseSepolia' ? link(FAUCET, 'Coinbase Developer Platform faucet') : null;
    status('bad', msg, hash ? txLink(net, hash) : null, faucet);
  }
  C.busy = false;
  render();
}

// The address of the machine a confirmed request made, or null if it made none. Through the factory, the machine is
// at the planned address once there is code there. A smart wallet can confirm a transaction that did not create it,
// so a successful receipt alone is not enough.
async function createdAddress(receipt) {
  if (receipt.status !== 'success') return null;
  return receipt.contractAddress ? getAddress(receipt.contractAddress) : null;
}

// Whether the transaction behind the hash is this very request: a call to the factory starting with this salt.
async function isOurRequest(reader, hash, salt) {
  if (!hash || !salt) return false;
  try {
    const tx = await retry(() => reader.getTransaction({ hash }));
    return !!tx.to && getAddress(tx.to) === getAddress(CREATE2_FACTORY) && tx.input.toLowerCase().startsWith(salt.toLowerCase());
  } catch (err) {
    console.warn(err);
    return false;
  }
}

// Whether there is code at the address: true, false, or null when the network could not be asked at all.
// Asks a few times, a couple of seconds apart, because a public node can be a block behind the one that gave the
// receipt, and never takes an answer from a block older than the receipt's.
async function machineAt(reader, address, minBlock, tries = 5) {
  let answered = false;
  for (let i = 0; i < tries; i++) {
    try {
      const latest = await reader.getBlockNumber({ cacheTime: 0 });
      if (minBlock == null || latest >= minBlock) {
        answered = true;
        if (hasCode(await reader.getCode({ address, blockTag: 'latest' }))) return true;
      }
    } catch (err) { answered = false; console.warn(err); }
    if (i < tries - 1) await new Promise((r) => setTimeout(r, codePollMs));
  }
  return answered ? false : null;
}

// Reads the new machine back, checks its code and every stored value, and shows the result.
// again: the done screen shown later for a machine already checked. Owner, price, sale and cards left may have
// changed since by design, so only what can never change is held to what was sent.
async function finish(net, values, hash, address, { again = false } = {}) {
  const reader = readerFor(net);
  status('wait', 'Created. Reading it back to check it.', txLink(net, hash));
  try {
    const read = (functionName) => retry(() => reader.readContract({ address, abi, functionName }));
    const { bytecode } = await import('./bytecode.js');
    const args = [values.owner, values.baseUri, values.price, values.provenance];
    const [state, owner, provenance, price, contractURI, code, expected] = await Promise.all([
      ...['machineState', 'owner', 'PROVENANCE', 'price', 'contractURI'].map(read),
      retry(() => reader.getCode({ address })),
      // The code these exact details produce, worked out by the network without sending anything.
      retry(() => reader.call({ data: encodeDeployData({ abi, bytecode, args }) })).then((r) => r.data),
    ]);
    saveRecord({ ...recordFor(net.key), network: net.key, hash, address, status: 'checked', values: encodeValues(values) });
    C.done = true;
    C.reviewed = null;
    showDone(net, values, hash, address, { state, owner, provenance, price, contractURI, code, expected }, again);
  } catch (cause) {
    throw Object.assign(new Error('unread'), { kind: 'unread', address, cause });
  }
}

async function recheck({ again = false } = {}) {
  const net = selectedNet();
  const rec = recordFor(net?.key);
  if (!(rec?.hash || rec?.planned || rec?.address) || C.busy) return;
  C.busy = true; render();
  status('wait', `Asking ${net.label} about the request.`, txLink(net, rec.hash));
  try {
    const reader = readerFor(net);
    const unreachable = () => Object.assign(new Error('unreachable'), { kind: 'unreachable' });
    const found = async (address, hash) => {
      saveRecord({ ...rec, status: rec.status === 'checked' ? 'checked' : 'created', address });
      await finish(net, decodeValues(net, rec.values), hash, address, { again: again && rec.status === 'checked' });
    };
    let receipt = null;
    if (rec.hash) {
      try {
        receipt = await reader.getTransactionReceipt({ hash: rec.hash });
      } catch (err) {
        const notFound = err instanceof TransactionReceiptNotFoundError || (err instanceof BaseError && err.walk((e) => e instanceof TransactionReceiptNotFoundError));
        // Through the factory the machine's address decides it, so a hash the network cannot read does not stop the look.
        if (!notFound && !rec.planned) throw err;
        if (!notFound) console.warn(err);
      }
    }
    const L = net.label;
    const keep = rec.status === 'created' || rec.status === 'checked';
    if (rec.planned || (keep && rec.address)) {
      // Through the factory (or for a machine already found), code at the address is the answer, whatever the hash says.
      const at = rec.planned || rec.address;
      const there = await machineAt(reader, at, receipt?.blockNumber ?? null, receipt ? 3 : 2);
      if (there === null) throw unreachable();
      if (there) {
        await found(getAddress(at), receipt ? rec.hash : rec.hash && rec.status !== 'sent' ? rec.hash : null);
      } else if (keep) {
        // Never forget a machine this page found before.
        status('bad', `This page could not find the machine at ${at} on ${L} right now. Do not send another. Select Check again in a minute.`);
      } else if (rec.hash && !receipt) {
        status('note', `${L} has not confirmed it yet. Do not send it again. Select Check again in a minute.`, txLink(net, rec.hash));
      } else if (receipt && receipt.status !== 'success' && await isOurRequest(reader, rec.hash, rec.salt)) {
        forgetRecord(net.key);
        status('bad', 'The network turned that request down, so no machine was created. Check the details and try again.', txLink(net, rec.hash));
      } else {
        status('note', `The machine is not on ${L} yet. Do not send it again. Select Check again in a minute. If your wallet's activity list shows nothing from this page, tick the box below to send a new one.`, txLink(net, rec.hash));
      }
    } else if (!receipt) {
      status('note', `${L} has not confirmed it yet. Do not send it again. Select Check again in a minute.`, txLink(net, rec.hash));
    } else {
      const address = await createdAddress(receipt);
      if (address) {
        await found(address, rec.hash);
      } else {
        forgetRecord(net.key);
        status('bad', receipt.status === 'success'
          ? 'That transaction went through but created no machine. Check the details and try again.'
          : 'The network turned that request down, so no machine was created. Check the details and try again.', txLink(net, rec.hash));
      }
    }
  } catch (err) {
    console.warn(err);
    status('bad', err?.kind === 'unread'
      ? `The machine was created at ${err.address}, but this page could not read it back. Do not send it again. Select Check again in a minute.`
      : `This page could not reach ${net.label}. Do not send it again. Select Check again in a minute.`, txLink(net, rec.hash));
  }
  C.busy = false;
  render();
}

function showDone(net, values, hash, address, got, again = false) {
  const [statePrice, remaining, saleOpen] = got.state;
  const wantUri = `${values.baseUri}collection.json`;
  const checks = [
    ['Owner', got.owner, again ? null : getAddress(got.owner) === values.owner],
    ['Price', `${formatEther(got.price)} ETH`, again ? null : got.price === values.price && statePrice === values.price],
    ['Card files address', got.contractURI.slice(0, -'collection.json'.length), got.contractURI === wantUri],
    ['Card fingerprint', got.provenance, got.provenance.toLowerCase() === values.provenance],
    ['Sale', saleOpen ? 'Open' : 'Closed', again ? null : saleOpen === false],
    ['Cards left', String(remaining), again ? null : remaining === 100n],
    ['Contract code', 'The code this page sent', !!got.code && got.code !== '0x' && got.code.toLowerCase() === (got.expected || '').toLowerCase()],
  ];
  const allGood = checks.every((c) => c[2] !== false);
  const explorers = [
    net.explorer && link(`${net.explorer}/address/${address}`, `View on ${net.explorerName}`),
    net.blockscout && link(`${net.blockscout}/address/${address}`, 'View on Blockscout'),
  ].filter(Boolean);
  const varRow = (name, value, note) => h('div', { class: 'create-var' },
    h('span', { class: 'create-var-name' }, name), h('code', { 'data-var': name }, value), copyButton(value, `Copy ${name}`),
    note ? h('span', { class: 'create-note' }, note) : null);
  const priceEth = formatEther(values.price);
  const ctor = abi.find((x) => x.type === 'constructor');
  const ctorArgs = encodeAbiParameters(ctor.inputs, [values.owner, values.baseUri, values.price, values.provenance]).slice(2);
  const siteHasMachine = contractAddress && !(contractAddress === address && chainInfo.id === net.id);

  $('cwDone').replaceChildren(...[
    h('h3', null, `Done. The machine is on ${net.label}.`),
    h('div', { class: 'create-addr' }, h('code', { id: 'cwAddress' }, address), copyButton(address, 'Copy the machine address')),
    explorers.length ? h('p', { class: 'create-links' }, ...explorers.flatMap((a, i) => (i ? [' ', a] : [a]))) : null,
    h('p', null, allGood && again
      ? 'This page read the machine back again. Its card files address, card fingerprint and code match what was sent. Owner, price, sale and cards left show what they are now.'
      : allGood ? 'This page read the new machine back. Everything matches what you saw before sending.'
      : h('strong', null, 'Something does not match what you saw before sending. Do not use this machine. Ask for help before going on.')),
    h('dl', { class: 'admin-dl', id: 'cwChecks' }, ...checks.map(([dt, dd, ok]) => h('div', { 'data-ok': ok === null ? 'now' : String(ok) },
      h('dt', null, dt), h('dd', null, dd, ok === null ? h('span', { class: 'create-note' }, ' (now)')
        : h('span', { class: ok ? 'create-ok' : 'create-no' }, ok ? ' Matches' : ' Does not match'))))),
    h('p', { class: 'create-warn', id: 'cwKeepOpen' }, h('strong', null, 'Keep this tab open until the source code is published. '),
      'Copy the machine address and the constructor arguments into a note too. After a reload, select Show the done screen again. Once the site has the machine address on Base, this panel is gone.'),
    h('h3', null, 'Next: publish the source code, then point the site at the new machine'),
    siteHasMachine
      ? h('p', { class: 'create-warn', id: 'cwSiteHas' }, `This site now runs machine ${contractAddress} on ${chainInfo.label}. Only change the settings below if you mean to move the site to the new machine. Cards already sold stay on the old one.`)
      : null,
    h('ol', { class: 'create-steps' },
      // First, while this screen and its constructor arguments are still here (Step 4 of the launch guide).
      net.mainnet
        ? h('li', { id: 'cwPublish' }, h('strong', null, 'Publish the source code first. '),
          'On Blockscout, open the machine, then Contract, then Verify & publish. Choose Solidity (Standard JSON input), upload ',
          link('/source/SplatzMachine.input.json', 'this file'),
          `, and enter the contract name SplatzMachine and the compiler version ${COMPILER}. If it asks for a license, pick No License (None). Leave Try to fetch constructor arguments automatically on. Only if that fails, paste these constructor arguments:`,
          varRow('Constructor arguments', ctorArgs),
          'Go on only when it says the source is verified and matches. A developer can do the same from the command line (contracts/DEPLOY-ADVANCED.md). It needs no key.')
        : null,
      h('li', null, 'In Cloudflare, open Workers & Pages, then the street-splatz Pages project, then Settings, then Variables and Secrets. Pick Production, not Preview.'),
      h('li', null, 'Set these variables as plain text (not Secret or Encrypt). Leave SITE_URL as it is.',
        varRow('VITE_CHAIN', net.key), varRow('VITE_CONTRACT_ADDRESS', address),
        priceEth !== DEFAULT_PRICE_ETH
          ? varRow('VITE_FIFTY_CENT_PRICE_ETH', priceEth, `Only if ${priceEth} ETH is about 50 cents. It keeps the "about 50 cents" note next to the price.`)
          : null),
      h('li', null, 'Redeploy the site. Changing a variable does not update the site by itself. In Cloudflare, open Deployments, find the latest production deployment, open its ... menu and select Retry deployment. Pushing a change to the production branch works too.'),
      h('li', null, 'When the new site is up, come back to this page, connect the owner wallet and select Open sale. The sale stays closed until you do.')),
    net.key === 'baseSepolia'
      ? h('p', { class: 'create-note' }, 'This is a test machine on Base Sepolia. The real one is created on Base.')
      : null,
    txLink(net, hash) ? h('p', { class: 'create-note' }, txLink(net, hash)) : null,
  ].filter(Boolean));
  $('cwDone').hidden = false;
  $('cwStatus').replaceChildren();
  render();
}

export function setupCreate({ show }) {
  const nets = Object.values(NETWORKS);
  // A request that has not been seen through picks its own network, so its note shows straight away.
  const all = loadAll();
  const open = nets.find((n) => all[n.key] && all[n.key].status !== 'checked');
  $('cwNets').replaceChildren(...nets.map((n, i) => h('label', { class: 'create-radio' },
    h('input', { type: 'radio', name: 'cwNet', value: n.key, checked: open ? n === open : i === 0 }), h('span', null, n.what))));
  $('cwBase').value = defaultBaseUri({ metadataCid: buildIpfs.metadataCid, siteUrl: buildSiteUrl });
  $('cwOwner').value = expectedOwner || '';
  $('cwPrice').value = DEFAULT_PRICE_ETH;
  $('cwProv').textContent = checkProvenance(buildProvenance).value || 'Missing from this build';
  const siteProblem = siteUrlProblem(buildSiteUrl);
  $('cwSiteWarn').hidden = !siteProblem;
  if (siteProblem) {
    $('cwSiteWarn').textContent = `${siteProblem} The card files of this site point at the wrong place. Go back to Step 1 of the launch guide: add SITE_URL in Cloudflare (Settings, Variables and Secrets, Production), retry the latest deployment, then reload this page.`;
  }

  $('cwConnect').addEventListener('click', connect);
  $('cwForm').addEventListener('submit', review);
  $('cwSend').addEventListener('click', send);
  $('cwEdit').addEventListener('click', edit);
  $('cwRecheck').addEventListener('click', () => recheck());
  $('cwShowDone').addEventListener('click', () => recheck({ again: true }));
  $('cwNets').addEventListener('change', () => { $('cwAnother').checked = false; render(); });
  for (const id of ['cwMainnetOk', 'cwWarnOk', 'cwAnother']) $(id).addEventListener('change', render);
  $('cwRetype').addEventListener('input', render);
  for (const id of ['cwOwner', 'cwBase', 'cwPrice']) $(id).addEventListener('input', () => $(id).setAttribute('aria-invalid', 'false'));

  const reveal = () => {
    $('adCreate').hidden = false;
    $('adCreateShow').hidden = true;
    render();
  };
  $('adCreateShow').addEventListener('click', () => { reveal(); $('adCreate').scrollIntoView({ block: 'start' }); });
  if (show) reveal();
  else $('adCreateShow').hidden = false;
}
