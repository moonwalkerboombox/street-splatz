# Launching Street Splatz

This is the launch order, written for the owner. Do the steps in order. The launch goes straight to Base, the real network. (A free test network, Base Sepolia, exists for developers. See [DEPLOY-ADVANCED.md](DEPLOY-ADVANCED.md). You do not need it.)

1. Check the site on Cloudflare Pages.
2. The assistant puts the card art and card files on IPFS.
3. Create the machine (the contract) on Base, from the owner page.
4. Publish the machine's source code. Do this before step 5.
5. Give the site the machine address and redeploy.
6. Open the sale.
7. Do one real pull.
8. Withdraw.

## The price

The price is 0.0004 ETH a pull. Today (5 December 2026) ETH is about $1,323, so 0.0004 ETH is about 53 cents, and the site says "about 50 cents" next to it. Nothing needs to be set in Cloudflare for that note: 0.0004 ETH is the site's default. If the owner later changes the price, the note goes away by itself (see contracts/DEPLOY-ADVANCED.md to bring it back).

## What you need

- **The owner wallet:** `0x068DD4e44b30A123104bc80402011c655c90B96d`, in the Coinbase Wallet extension in Chrome. It creates the machine, controls it and gets the money and the 7 percent royalty. It needs a little ETH on Base: **at least $2 worth**. It has about $4.70 now (0.00358 ETH), which is enough. Creating the machine is the biggest fee, and on Base it is usually a few cents.
- **Your Pinata account.** Keep it. It keeps the card files online. The assistant does the upload. If you make a new Pinata API key for it, give the key both the **pinFileToIPFS** (Pinning) and **pinList** (Data) permissions, or simply make it an admin key.
- **Your Cloudflare account,** with the Pages project `street-splatz`.

**Key safety.** Never paste a private key or recovery phrase into chat, email, a web page or a file. The owner page never asks for one. Your key stays in the wallet.

## Step 1. Check the site on Cloudflare Pages

The site is the Cloudflare Pages project `street-splatz` at https://street-splatz.pages.dev. Until it has a machine address, it runs in preview mode: the machine shows, the coin says The Machine opens soon and no wallet is asked for anything.

The Cloudflare dashboard changes its labels now and then. If a name below is a little different on your screen, pick the closest one.

1. In the Cloudflare dashboard, go to **Workers & Pages** and select **street-splatz**.
2. Open **Settings**, then **Build** (older dashboards call it **Builds & deployments**).
   - Under **Build configuration**, check **Build command** and **Build output directory**. To change them, select **Edit configurations**, then **Save**.
   - Under **Branch control**, check **Production branch**. It is a dropdown.

| Setting | Value |
|---|---|
| Production branch | `claude/practical-hawking-wcrwrw` |
| Build command | `npm ci && npm ci --prefix site && npm run build` |
| Build output directory | `site/dist` |

3. Open **Settings**, then **Variables and Secrets**. At the top of that section there is an environment choice: pick **Production**, not Preview. Check this one variable is there. If it is not, select **Add**, leave the type as **Text** (plain text, **not** Secret or Encrypt), type the name and value, then **Save**:

| Variable | Value |
|---|---|
| `SITE_URL` | `https://street-splatz.pages.dev` |

4. A variable change takes effect only after a new deployment. Go to **Deployments**, find the latest production deployment, open its **...** menu and select **Retry deployment**. If you do not see **Retry deployment** there, open that deployment, select **Manage deployment**, then **Retry deployment**, or ask the assistant to push a small change, which starts a new deployment too.
5. When it is done, open https://street-splatz.pages.dev/meta/1.json. Its `image` line must start with `https://street-splatz.pages.dev`.

From now on every push to the production branch rebuilds the site. Pushes to other branches do not change the live site.

## Step 2. The card files go on IPFS (the assistant does this)

The machine points at the card files for good, so they go on IPFS, where nobody can change them. You do nothing here except keep the Pinata account. The site keeps showing its own lighter copies of the art.

The assistant:

1. Uploads the 100 card pictures to Pinata as one folder.
2. Points each card's info file at its picture on IPFS. Nothing else in the files changes.
3. Uploads the 100 card info files and the collection file as a second folder.
4. Checks every one of the 201 files through the public IPFS gateways: each must come through at least one gateway with exactly the uploaded bytes, and no gateway may give different bytes.
5. Runs the rehearsal again on a private copy of Base with the real files.
6. Pushes the result to the production branch, which rebuilds the site.

The assistant gives you the card files address, which looks like `ipfs://bafy.../`, and the new card fingerprint. The card fingerprint changes in this step. That is expected: it covers the final card files.

The site build checks that the fingerprint matches the uploaded files. If it does not, the build stops and the live site stays as it was. Until this step is done, the owner page will not create a machine on Base at all.

## Step 3. Create the machine on Base

1. Wait for the rebuild from step 2 to finish (**Deployments** in Cloudflare).
2. In Chrome, open https://street-splatz.pages.dev/admin. The page shows **Create the machine**.
3. **Base, the real launch (recommended)** is already picked. Leave it.
4. Select **CONNECT WALLET**. If a list of wallets appears, pick **Coinbase Wallet**. In the Coinbase Wallet popup select **Connect**. The page then says **Connected: 0x068D...**.
   - If the page shows **This is not the owner wallet this site expects**, switch to `0x068D...B96d` in Coinbase Wallet (the wallet name at the top of the extension), then **reload this page** and connect again.
5. Check the details. The page fills them in:

| Field | What it should be |
|---|---|
| Owner wallet | `0x068DD4e44b30A123104bc80402011c655c90B96d` |
| Card files address | The `ipfs://bafy.../` address from step 2, with the slash at the end |
| Price per pull in ETH | 0.0004 (already filled in) |
| Card fingerprint | The fingerprint from step 2 |

6. Select **CHECK DETAILS**. The page opens the card files and card 1's picture through several public IPFS gateways and compares them with the uploaded files (by sha256) before anything is sent. One gateway with exactly the uploaded bytes is enough; the review shows how many matched under **IPFS check**. A busy gateway does not stop you. This can take up to a minute. The form (step 3 on the page) is then replaced by **4. Check what will be sent**, so the page's numbers go 1, 2, 4, 5. That is normal.
7. Read **4. Check what will be sent**. Boxes that may appear:
   - **This is real money and cannot be undone.** Always there on Base. That is normal.
   - **This machine cannot be created from this page yet.** (red) Nothing can be sent. Send its text to the assistant. On Base this appears when a gateway gave different bytes than the uploaded files, or when no gateway at all gave the uploaded bytes (then wait a few minutes and check again).
   - **Check the owner wallet.** The connected wallet or the owner is not the expected one, or they differ. Stop and send its text to the assistant. With the owner wallet connected and the owner field unchanged, this box does not appear.
   - **Please read before you go on.** with the tick box **I read these warnings and the details are right.** Send its text to the assistant, and tick only if the assistant says so. Waiting a few minutes, then **Change details** and **CHECK DETAILS** again, often clears it.
8. Tick **I understand. Create it on Base.** Select **CREATE THE MACHINE**. The page may ask Coinbase Wallet to switch to Base: accept. Then the wallet shows the request with a network fee and no other payment: select **Confirm**.
9. Wait a few seconds. Every line must say **Matches**, including **Contract code**.
10. **Keep this tab open until step 4 is finished.** Copy the machine address and the **Constructor arguments** (the **Copy** button next to them) into a note. If the tab is reloaded, select the network Base and **Show the done screen again**. After step 5 this panel is gone for good.

The sale starts closed. Nobody can buy yet.

If the page says the request was sent but not confirmed, do not send it again. Wait a minute and select **Check again**, also after a reload.

## Step 4. Publish the source code

Do this right after step 3, before step 5. This puts the machine's code next to its address, so buyers can read it. It needs no key and no account. The done screen lists it first.

1. Download https://street-splatz.pages.dev/source/SplatzMachine.input.json. The done screen links it.
2. Open the machine on Blockscout: `https://base.blockscout.com/address/` plus the machine address. The done screen links it.
3. Open the **Contract** tab and select **Verify & publish**.
4. Choose **Solidity (Standard JSON input)**. Contract name, if it asks: `SplatzMachine`. Compiler: `v0.8.28+commit.7893614a`. If it asks for a license, pick **No License (None)**. Upload the file.
5. Leave **Try to fetch constructor arguments automatically** on. Only if that fails, paste the constructor arguments from the done screen (or your note).
6. Wait until Blockscout says the contract is verified. If it says the code does not match, or asks for something not listed here, stop and ask the assistant.

Basescan keeps its own list and can take a day. Blockscout is enough.

## Step 5. Give the site the machine address and redeploy

1. In Cloudflare, open **street-splatz**, **Settings**, **Variables and Secrets**, and pick **Production** at the top.
2. Set these as **Text** (not Secret or Encrypt), then **Save**:

| Variable | Value |
|---|---|
| `SITE_URL` | `https://street-splatz.pages.dev` (leave it) |
| `VITE_CHAIN` | `base` |
| `VITE_CONTRACT_ADDRESS` | the machine address from step 3 |

3. Go to **Deployments**, open the **...** menu of the latest production deployment and select **Retry deployment** (or **Manage deployment**, then **Retry deployment**, as in step 1).
4. Open https://street-splatz.pages.dev. It should show 0/100 pulled, the machine address in the fine print and The Machine is closed for now.

## Step 6. Open the sale

Only after Blockscout shows the source as verified.

Open https://street-splatz.pages.dev/admin with the owner wallet. Select **CONNECT WALLET**, check it says your wallet **is the owner.** and select **Open sale**. The page first asks **Open the sale? Anyone will be able to pull.** in a browser box: select **OK**. Then select **Confirm** in Coinbase Wallet.

## Step 7. One real pull

Before telling anyone, pull one card yourself with real money. A phone wallet app or the Chrome wallet both work.

1. Drop a coin and approve. It costs 0.0004 ETH (about 50 cents) plus a network fee of well under a cent.
2. Check The Peel shows your card and the counter says 1/100.
3. Select **View on OpenSea** and check the card art and traits show. OpenSea can take a few minutes the first time.

## Step 8. Withdraw

On the owner page, select **Withdraw**. The page first asks **Withdraw ... ETH to the owner wallet?** in a browser box: select **OK**, then **Confirm** in Coinbase Wallet. The money from the pulls goes to the owner wallet. The owner wallet pays only the small fee for the withdraw itself.

If steps 6 to 8 work, The Machine is live.

## Things to know

- The price is 0.0004 ETH a pull. The owner page can change it later.
- Royalty is 7 percent, paid to the current owner.
- Ownership can move to another wallet but can never be given up. It is a two-step change that the assistant can walk you through. The owner page does not do it.
- The pick uses public block data. It is not verifiable randomness, and the site says so.
- Every pull is sent with a fixed gas limit of 200,000 so it cannot run out. Unused gas is not charged.
- Cloudflare and marketplaces cache card files for up to a day.
- For developers: the command line way, the Base Sepolia test network, the IPFS commands and the rehearsal on a copy of Base are in [DEPLOY-ADVANCED.md](DEPLOY-ADVANCED.md).
