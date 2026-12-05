# Launching Street Splatz: the command line way

This is for developers. The owner does not need any of it: [DEPLOY.md](DEPLOY.md) covers the whole launch from the owner page and the wallet app.

## Tools

You need Node 22 and this repo on your computer. At the repo root run:

```
npm run setup
npm test
```

Both must pass. Then move into the contracts folder. Every `forge` and `cast` command in this file runs from there.

```
cd contracts
alias forge="node node_modules/@foundry-rs/forge/bin.mjs"
alias cast="node node_modules/@foundry-rs/cast/bin.mjs"
```

## Create the machine from the command line

This does the same as the owner page in step 3 of DEPLOY.md, with Foundry.

**Wallets.** Here a separate deployer wallet pays the fee to create the contract. It can be a throwaway with a few cents of ETH on Base. Only the owner wallet's public address is needed.

**Key safety.** Store the deployer key in Foundry's encrypted keystore. This command asks for the key and a password and keeps both out of your shell history:

```
cast wallet import splatz-deployer --interactive
```

Use it with `--account splatz-deployer`. The other way, `--private-key 0x...`, leaves the key in your shell history. Only do that with a throwaway key.

Set what the deploy script needs:

```
export OWNER_ADDRESS=0xYourOwnerPublicAddress
export BASE_URI=$(node -p "require('../assets/ipfs.json').baseUri")   # ipfs://<metadata folder CID>/
export PROVENANCE=$(node -p "require('../assets/provenance.json').provenance")
```

| Variable | Meaning |
|---|---|
| `OWNER_ADDRESS` | Public address of the owner wallet. |
| `BASE_URI` | `ipfs://<metadata folder CID>/` from `assets/ipfs.json` (see IPFS below), or a site address plus `/meta/`. It must start with `https://` or `ipfs://`, end with a slash and have no spaces. The owner page accepts both. |
| `PROVENANCE` | The fingerprint of all card files, from `assets/provenance.json`. |
| `PRICE_WEI` | Optional. A whole number of wei, not ETH. The default is `400000000000000`, which is 0.0004 ETH (about 50 cents in December 2026). |

The script stops if the owner is the zero address, the base URI is not a web address that ends with a slash, or the provenance is empty.

It also stops if `PRICE_WEI` is set to anything other than a whole number of wei between 0.000001 ETH and 0.1 ETH. Typing `0.0004` stops the script. It does not fall back to the default. To leave the price at the default, do not set `PRICE_WEI` at all (`unset PRICE_WEI`). Check the `price (wei)` line the script prints.

Optional test on Base Sepolia, a free test network. The launch does not need it. Dry run first, nothing is sent, then deploy:

```
forge script script/Deploy.s.sol:Deploy --rpc-url https://sepolia.base.org

forge script script/Deploy.s.sol:Deploy \
  --rpc-url https://sepolia.base.org \
  --account splatz-deployer \
  --broadcast
```

The output prints `SplatzMachine deployed at: 0x...`. Save it and publish the source (below) with `--chain base-sepolia`.

Base mainnet:

```
forge script script/Deploy.s.sol:Deploy \
  --rpc-url https://mainnet.base.org \
  --account splatz-deployer \
  --broadcast

export MACHINE=0xTheMainnetAddress
```

Check it. This prints the price, cards left (100), sale open (false) and the pulled cards (0):

```
cast call $MACHINE "machineState()(uint256,uint256,bool,uint256)" --rpc-url https://mainnet.base.org
cast call $MACHINE "owner()(address)" --rpc-url https://mainnet.base.org
```

Then publish the source (step 4 of DEPLOY.md) and go on with step 5.

## Publish the source code

Anyone can do this, at any time, with no key. For a machine the owner created on the owner page, use the owner, card files address and price the page showed.

```
export MACHINE=0xTheMachineAddress
```

For Base Sepolia use `--chain base-sepolia` and `https://base-sepolia.blockscout.com/api/`. For Base use `--chain base` and `https://base.blockscout.com/api/`. Sourcify needs only the address:

```
forge verify-contract $MACHINE src/SplatzMachine.sol:SplatzMachine \
  --chain base --verifier sourcify
```

Blockscout also needs the values the machine was created with:

```
forge verify-contract $MACHINE src/SplatzMachine.sol:SplatzMachine \
  --chain base --verifier blockscout \
  --verifier-url https://base.blockscout.com/api/ \
  --constructor-args $(cast abi-encode "constructor(address,string,uint256,bytes32)" \
      0xOwnerAddress "ipfs://<metadata folder CID>/" 400000000000000 \
      $(node -p "require('../assets/provenance.json').provenance"))
```

`contracts/abi/SplatzMachine.input.json` is the same compiler input these commands send, for upload in an explorer's web form.

## Owner commands

The owner page at `/admin` covers open, close, price and withdraw. The same from the command line, with the owner key in the keystore (`cast wallet import splatz-owner --interactive`):

```
cast send $MACHINE "setSaleOpen(bool)" true --rpc-url https://mainnet.base.org --account splatz-owner
cast send $MACHINE "setSaleOpen(bool)" false --rpc-url https://mainnet.base.org --account splatz-owner
cast send $MACHINE "setPrice(uint256)" 350000000000000 --rpc-url https://mainnet.base.org --account splatz-owner
cast send $MACHINE "withdraw()" --rpc-url https://mainnet.base.org --account splatz-owner
cast send $MACHINE "setBaseURI(string)" "ipfs://<new metadata folder CID>/" --rpc-url https://mainnet.base.org --account splatz-owner
```

`setBaseURI` is only for moving the card files to a new address. It does not change the card fingerprint, which covers the card files as they were when the machine was created. The new value must end with a slash. The contract refuses one that does not.

`setPrice` takes wei and refuses zero. After a price change the site drops the "about 50 cents" note by itself. To bring the note back at the new price, set `VITE_FIFTY_CENT_PRICE_ETH` to the new price in Cloudflare (Pages project, **Settings**, **Variables and Secrets**, **Production**) and retry the latest deployment.

Moving ownership to another wallet takes two steps, so a mistyped address cannot lose the machine:

```
cast send $MACHINE "transferOwnership(address)" 0xNewOwner --rpc-url https://mainnet.base.org --account splatz-owner
cast call $MACHINE "pendingOwner()(address)" --rpc-url https://mainnet.base.org
# then, from the new owner wallet:
cast send $MACHINE "acceptOwnership()" --rpc-url https://mainnet.base.org --account splatz-new-owner
```

Nothing changes until the new wallet accepts. Until then the old owner keeps every control, the money and the royalties, and can name a different wallet to correct a mistake.

## Local rehearsal with anvil

Anvil is a pretend chain on your own computer. From the repo root:

```
npm run build:assets
npm run anvil            # leave it running, open a second terminal
npm run deploy:local
npm run dev              # then open http://localhost:5173
```

`npm run deploy:local` runs the same deploy script as a real launch, opens the sale and tells the site where the contract is. It uses anvil's built in test accounts and no keys.

## Card files on IPFS

The contract's base URI is `ipfs://<metadata folder CID>/`. `tokenURI(n)` is the base URI plus `n.json` (no zero padding) and `contractURI()` is the base URI plus `collection.json`. Each card file's `image` is `ipfs://<images folder CID>/NNN.png`. The site keeps serving its own copies under `/meta/` and `/img/`.

| Command | What it does |
|---|---|
| `npm run ipfs:upload -- --dry-run` | No network. Checks `assets/png` holds exactly `001.png` to `100.png` and prints the CID the images folder will get. |
| `npm run ipfs:upload` | Uploads `assets/png` as one folder, runs `ipfs:prepare` with its CID, then uploads `assets/ipfs-metadata` (`1.json` to `100.json` and `collection.json`). Records both CIDs, sizes and file lists in `assets/ipfs.json`. |
| `npm run ipfs:prepare -- <images CID>` | No network. Changes only the `image` line of each `assets/metadata/NNN.json` (checked line by line), writes `assets/ipfs-metadata`, recomputes `assets/provenance.json` and runs `build-assets`. The upload runs it for you. |
| `npm run ipfs:verify` | Fetches all 201 files from the public gateways in order (gateway.pinata.cloud, ipfs.filebase.io, ipfs.io, dweb.link, w3s.link, 4everland.io, nftstorage.link) and compares sha256 with the files here. A file passes when at least one gateway gives exactly its bytes; it asks on until two match and reports how many did. Any gateway with different bytes is a FAIL. Two files at a time, 429 and 5xx retried with a growing pause. Prints PASS or FAIL. |
| `npm run test:ipfs` | Tests the three scripts against a fake Pinata and fake gateways on this computer. |

The upload uses Pinata's folder endpoint, `POST https://api.pinata.cloud/pinning/pinFileToIPFS`, with one `file` field per file named `<folder>/<file>` and `pinataOptions` `{"cidVersion":1}`. It sends no `Authorization` header: in the assistant's environment the network proxy adds the Pinata key for `api.pinata.cloud`. Anywhere else, the script would need a key added.

**The Pinata key needs two permissions:** `pinFileToIPFS` (Pinning, to upload) and `pinList` (Data, the read-only check before each upload). A key without `pinList` stops the upload before anything is sent, with a message saying so. An admin key has both.

It is safe to run again. A folder recorded as uploaded in `assets/ipfs.json` is never sent again, and it refuses if the files changed since. A run that stopped mid upload first asks Pinata (`GET /data/pinList`) whether the folder arrived. Each folder's CID is worked out locally first with two chunking settings (kubo's 256 KiB raw leaf default, and the newer 1 MiB profile). Pinata does not publish its settings, so the upload records which one matched. If neither matches, it stops before the card files and asks for `npm run ipfs:verify -- images`. If Pinata ever answers with something that is not a CIDv1 folder (`bafy...`), the answer is recorded in `assets/ipfs.json` as `unconfirmed` and the script refuses to send that folder again, even with `--retry-unconfirmed`: a person looks in Pinata's Files list and decides.

`npm run ipfs:prepare` checks all 100 card files (and that `assets/metadata` holds nothing else) before it writes any of them, so a refusal leaves the repo as it was.

**The build ties the fingerprint to the upload.** Whenever `assets/ipfs.json` exists, `npm run build` (the Cloudflare build) stops unless both folders are `uploaded`, every picture and card file here has the sha256 recorded at upload, every card points at `ipfs://<images CID>/NNN.png`, `assets/ipfs-metadata/collection.json` is the uploaded one, and `assets/ipfs.json`, `assets/provenance.json` and a fresh computation give one fingerprint. The owner page gets the folder CIDs, that fingerprint and the sha256 of `1.json`, `collection.json` and `001.png`. On Base it will not create a machine unless the build has that record, the fingerprint it sends is the recorded one and the card files address is exactly `ipfs://<metadata CID>/`; and on any network a gateway that serves other bytes than the uploaded ones stops it. The page asks every gateway in `site/src/ipfs-gateways.js` for `collection.json`, `1.json` and card 1's `001.png`. One gateway giving exactly the recorded sha256 proves the file is published and right, so that is enough: the review lists how many matched under **IPFS check**, and a single match is a note with nothing to tick (a second is nice to have; public gateways often answer 429). On Base, no gateway with the recorded bytes for any of the three files stops it (a warning on the test networks). Without the IPFS record (test networks only) the bytes cannot be checked, so fewer than two answers is a warning to tick.

After the upload, commit `assets/metadata`, `assets/ipfs-metadata`, `assets/ipfs.json` and `assets/provenance.json` and push to the production branch. The owner page then fills the card files address with the IPFS folder.

## Rehearsal on a copy of Base

```
npm run rehearse
```

This starts anvil forking Base mainnet (chain ID 8453), builds the site as the launch build would be (`VITE_CHAIN=base`, `SITE_URL=https://street-splatz.pages.dev`) but pointed at the fork with `VITE_REHEARSAL_RPC_URL`, a setting the real build refuses. It lets the fork act as the owner wallet, then drives the real pages in Chromium with the test wallet: creates the machine on the owner page and requires a review with nothing to tick, checks the done screen (Publish first, the compiler string, the constructor arguments against the creation transaction, the source file, and Show the done screen again after a reload), opens the sale, pulls three cards as a buyer, checks the counter, The Peel, `tokenURI` and `contractURI`, fetches those files and the pictures through the gateways in order and compares sha256 (at least one gateway with the exact bytes, none with other bytes), withdraws, checks the owner got exactly 3 x 0.0004 = 0.0012 ETH, closes the sale and checks a pull is refused. It prints PASS or FAIL. No real money moves.

The card files come two ways. Before `assets/ipfs.json` exists it is a **simulated** upload: the real CIDs are worked out locally, the card files are pointed at the pictures folder and the new fingerprint is computed in `site/.rehearsal/ipfs-assets`, and local gateways serve those exact files. Nothing in `assets/` changes. Once `assets/ipfs.json` exists it uses the **real** upload and the real public gateways (fetched by Node through the proxy and handed to the page with the gateways' own CORS headers).

Not covered: the Coinbase Wallet extension itself (a test wallet stands in), Blockscout's form, and real fees. The fork's gas price is not Base's, so the rehearsal also prints an estimate at the fork block's real base fee (it leaves out Base's small L1 data fee).

The owner page can also create a machine on Base Sepolia. It is listed there as optional.
