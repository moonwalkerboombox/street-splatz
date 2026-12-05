# Launching Street Splatz

This is the full launch order, written for the owner. Do the steps in order and do not skip the rehearsal.

1. Put the site on Cloudflare in preview mode, so the final site address is known.
2. Rehearse everything on Base Sepolia, a free test network, starting with creating a test machine from the owner page.
3. Create the machine (the contract) on Base mainnet, from the owner page.
4. Give the site the contract address and redeploy the site.
5. Open the sale.
6. Do one real pull before telling anyone.

Why this order: the contract stores the address of the card files, and that address is the site address plus `/meta/`. So the site address has to exist first.

## Before you start

You need no terminal and no tools on your computer. Everything below happens in the Cloudflare dashboard and on the site's owner page, in the wallet app you already use.

**Final card art.** The contract stores a fingerprint of all 100 card files, and it can never be changed. The art and metadata in `assets/` must be final before step 3. Placeholder art is fine for steps 1 and 2.

**The owner wallet** controls the machine and receives the money and the royalties. In steps 2 and 3 it also creates the machine and pays the small network fee. Only its public address is ever shared. Its key never leaves the wallet.

**Key safety.** Never paste a private key or recovery phrase into chat, email, a web page or a file in this repo. The owner page never asks for one.

## Step 1. Put the site on Cloudflare in preview mode

In preview mode the site shows the machine and all 100 locked gumballs, the coin says The Machine opens soon, and no wallet is ever asked for anything.

1. Push this repo to GitHub. Cloudflare builds one branch, the production branch. It is the repo's default branch (`main`) unless you pick another one later under **Settings**, **Build**, **Branch control**. Make sure the launch work is on that branch: merge it into `main` first.
2. In the Cloudflare dashboard go to **Workers & Pages**, select **Create application**, then **GitHub**. Sign in to GitHub if asked and pick this repo.
3. Name the project `street-splatz`. The name must match the `name` in `wrangler.jsonc`.
4. Set the build settings:

| Setting | Value |
|---|---|
| Root directory | leave empty (the repo root) |
| Build command | `npm ci && npm ci --prefix site && npm run build` |
| Deploy command | `npx wrangler deploy` |

5. Add no variables yet. Select **Save and Deploy**.
6. When it finishes, Cloudflare shows the site address. It looks like `https://street-splatz.YOUR-NAME.workers.dev`. Open it and check the machine shows in preview mode.
7. If you want your own domain, add it now: in the Worker, open **Settings**, **Domains & Routes**, select **Add**, then **Custom domain**, and type the domain. The domain must already be on your Cloudflare account. Wait until it shows as active and the site opens on it. Decide this before step 3, because the mainnet machine will point at this address for good.
8. Go to **Settings**, **Build**, **Build variables and secrets** and add one variable. These are the settings for production builds. If Cloudflare also shows settings for Previews, leave those alone. Use the final site address with no slash at the end:

| Variable | Value |
|---|---|
| `SITE_URL` | `https://your-final-site-address` |

9. Redeploy the site. Changing a variable does not update the site by itself. Retry the latest build (**Deployments**, then **View build history**), or push any commit to the production branch.
10. Check that `https://your-final-site-address/meta/1.json` opens and that the `image` line inside it starts with your site address.

From now on every push to the production branch rebuilds and redeploys the site. Pushes to other branches do not change the live site.

## Step 2. Rehearse on Base Sepolia

Base Sepolia is a test network. The ETH on it is free and worth nothing. The point is to run the whole launch once where mistakes cost nothing.

You need the wallet app you already use: a browser extension such as MetaMask or Coinbase Wallet, or the built-in browser inside a phone wallet app. Your keys stay in the wallet. Nothing on this page ever asks for them.

1. Get free test ETH on Base Sepolia for the owner wallet and for a phone wallet. 0.01 test ETH each is plenty. One faucet that works is the Coinbase Developer Platform faucet (https://portal.cdp.coinbase.com/products/faucet): sign in, choose Base Sepolia and paste the wallet address. Base lists other faucets on docs.base.org. Some faucets ask for a sign in or a small balance on Ethereum mainnet first.
2. Open `https://your-final-site-address/admin` in the wallet's browser. While the site has no contract address, the page shows **Create the machine** at the top.
3. Under **Pick the network**, choose **Base Sepolia, the free rehearsal**.
4. Select **Connect wallet** and approve in the wallet. If the page says the site was built without its public address, go back to step 1.8.
5. Check the details. The page fills them in for you:

| Field | What it is |
|---|---|
| Owner wallet | The wallet that controls the machine and gets the money. It starts as the connected wallet. You can paste another address. |
| Card files address | Your site address plus `/meta/`, from the `SITE_URL` you set in step 1. It must start with `https://` and end with a slash. The page also opens the card files to check they are there. |
| Price per pull in ETH | Starts at 0.0003. It must be from 0.000001 to 0.1 ETH. You can change it later on the owner page. |
| Card fingerprint | Read only. It comes from `assets/provenance.json` when the site is built. |

6. Select **Check details**. The page refuses anything the deploy script would refuse and says what to fix. Nothing goes to the wallet until the details pass.
7. Read **Check what will be sent**. It lists the network, the owner, the card files address, the price, the fingerprint and that the sale starts closed. If it shows warnings in a yellow box (for example the card files did not open, or the owner is not a plain wallet), read them. Fix the details unless you are sure, and only then tick the box under them.
8. Select **Create the machine**. If the wallet is on another network, it asks to switch (or to add Base Sepolia). Say yes. Then approve the request. It costs only a network fee.
9. Wait a few seconds. The page shows the new machine address, with **Copy** and links to Basescan and Blockscout. It reads the new machine back and checks the owner, price, card files address, fingerprint, that the sale is closed and that 100 cards are left. Each line should say **Matches**.

If the wallet request is closed, the switch is refused or the wallet has too little ETH, the page says so and nothing is sent. You can fix it and try again on the same page. If the wallet will not switch, tap the network name at the top of the wallet and choose Base Sepolia. If it is not in the list, add it in the wallet's network settings.

If the page says the request was sent but not confirmed yet, or that it never heard back from the wallet, do not send it again. The page hides the form and shows **Check again** instead. Wait a minute and select it, also after a reload. Only if your wallet's activity list shows that nothing was sent, tick the box under the note and try again.

The page then says exactly what to set in Cloudflare. Under **Settings**, **Build**, **Build variables and secrets** (the production settings), set:

| Variable | Value |
|---|---|
| `SITE_URL` | `https://your-final-site-address` (leave it as it is) |
| `VITE_CHAIN` | `baseSepolia` |
| `VITE_CONTRACT_ADDRESS` | the address the page showed |

Redeploy the site. Then rehearse all of this:

1. Open `https://your-final-site-address/admin` with the owner wallet. Connect and select **Open sale**.
2. Open the site on a phone, inside a wallet app. Drop a coin and pull a card. Check that The Peel shows a card and that the counter moves.
3. Pull a second card with **Crank again**.
4. On the owner page, select **Withdraw** and check the test ETH arrives in the owner wallet.
5. On the owner page, close the sale and check the site says The Machine is closed for now.

Fix anything that goes wrong here before moving on.

Practise publishing the source code on the rehearsal machine too. See **Publish the source code** below.

## Step 3. Create the machine on Base mainnet

Only after the rehearsal works from start to finish, including a pull from a phone.

1. Check that `https://your-final-site-address/meta/1.json` opens in a browser and that its `image` line starts with your final site address. The mainnet machine points at this address for good. Changing it later needs a developer.
2. Check the ETH price. If 0.0003 ETH is no longer about 50 cents, type a different price in the panel. If you launch at another price, also set `VITE_FIFTY_CENT_PRICE_ETH` in step 4.
3. Put a little ETH on Base in the owner wallet. About $1 worth is plenty. Creating the machine usually costs a few cents.
4. The site still points at the rehearsal machine, so open `https://your-final-site-address/admin?create` (or select **Create a new machine** at the bottom of the owner page).
5. Choose **Base, the real launch**, connect, check the details and select **Check details**. On the review, check the **Card files address** once more: it is the address you will keep.
6. The page asks you to confirm: **This is real money and cannot be undone.** Tick the box. If the owner is not the connected wallet, also type the last 4 characters of the owner address. Select **Create the machine** and approve in the wallet.
7. Check that every line says **Matches**, including **Contract code**. Copy the address.

The sale starts closed. Nobody can buy yet.

Publish the source code now, and do not open the sale until the explorer shows it as verified. See **Publish the source code** below.

Once the site runs on the Base machine (step 4), its owner page no longer offers **Create the machine** at all.

## Publish the source code

This puts the contract's source next to its address on the explorers, so buyers can read it, and it proves the machine runs exactly that source. It needs no key and no account. On Base mainnet it is required before you open the sale.

From a browser, with no tools:

1. Download the source file the site serves: `https://your-final-site-address/source/SplatzMachine.input.json`. The owner page links it on the done screen.
2. Open the machine on Blockscout (`https://base.blockscout.com` for Base, `https://base-sepolia.blockscout.com` for Base Sepolia). The owner page links it too.
3. Open the **Contract** tab and select **Verify & publish**.
4. Choose **Solidity (Standard JSON input)**. Contract name: `SplatzMachine`. Compiler: `v0.8.28+commit.7893614a`. Upload the file from step 1.
5. If it asks for constructor arguments, paste the ones the done screen shows (the Copy button next to **Constructor arguments**).
6. Wait until Blockscout says the contract is verified. Do not open the sale on Base until it does. If it says the code does not match, stop and ask a developer.

Basescan keeps its own list. If it does not show the source after a day, that is fine: Blockscout is enough to check the code before opening the sale. A developer can do the same from the command line, see [DEPLOY-ADVANCED.md](DEPLOY-ADVANCED.md).

The owner page sends the exact code this file compiles to. `npm run abi` keeps both in `contracts/abi/`, and the tests fail if either is out of date.

## Step 4. Give the site the contract address and redeploy

In Cloudflare, under **Settings**, **Build**, **Build variables and secrets** (the production settings), set:

| Variable | Value |
|---|---|
| `SITE_URL` | `https://your-final-site-address` |
| `VITE_CHAIN` | `base` |
| `VITE_CONTRACT_ADDRESS` | the Base mainnet address the owner page showed in step 3 |
| `VITE_FIFTY_CENT_PRICE_ETH` | Optional. Only if the price is not 0.0003 ETH. The price in ETH that is about 50 cents, such as `0.00025`. |

The site says "about 50 cents" next to the price only while the price on chain equals `VITE_FIFTY_CENT_PRICE_ETH` (0.0003 if you do not set it). At any other price it shows the ETH price alone and no dollar figure.

Redeploy the site (retry the latest build, or push to the production branch). The build stops with a clear message if `VITE_CONTRACT_ADDRESS` is set and `SITE_URL` is missing, or if either value is mistyped.

Open the site. It should show 0 of 100 pulled, the contract address in the fine print and The Machine is closed for now.

## Step 5. Open the sale

Only after the source code shows as verified (see **Publish the source code**).

Open `https://your-final-site-address/admin` with the owner wallet. Connect, check it says your wallet is the owner, and select **Open sale**. Confirm in the wallet.

## Step 6. One real pull

Before telling anyone, pull one card yourself with real money, from a phone, inside a wallet app.

1. Drop a coin and approve. It costs the price plus a network fee of well under a cent.
2. Check The Peel shows your card and the counter says 1 of 100.
3. Follow **View on OpenSea** and check the card art and traits show up. OpenSea can take a few minutes the first time.
4. On the owner page, select **Withdraw** and check the money arrives in the owner wallet.

If all four work, The Machine is live.

## Things to know

- Ownership can be moved but can never be given up. The move takes two steps: the owner calls `transferOwnership(address)`, then the new wallet calls `acceptOwnership()`. Royalties and withdrawals follow the current owner.
- `withdraw()` sends the whole balance to the owner. If the owner is a contract that refuses ETH, it fails and the money stays in the machine until ownership moves to a wallet that can receive it.
- The pick uses public block data. It is not verifiable randomness and a bot could cheat it. The site says so in the fine print.
- The gas a pull needs depends on which card comes out, from about 78,000 to about 126,000. The site sends every pull with a fixed limit of 200,000 so a pull cannot run out of gas. Unused gas is not charged.
- A pull must pay the exact price. If the owner changes the price while someone is at the machine, the site shows them the new price and asks again before any money moves.
- After changing the contract, even a comment, run `npm run abi` at the repo root. It refreshes the ABI, the creation code and the source file in `contracts/abi/`, and their copies `site/src/abi.js`, `site/src/bytecode.js` and `site/public/source/SplatzMachine.input.json`. The tests fail if any is out of date.
- For developers: the command line way to create the machine, publish the source, run the owner commands and rehearse on a local chain is in [DEPLOY-ADVANCED.md](DEPLOY-ADVANCED.md).
- Card art and metadata are cached for up to a day by Cloudflare and by marketplaces. After replacing card files, expect a delay before everyone sees the new ones.
