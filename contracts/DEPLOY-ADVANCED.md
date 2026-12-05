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

This does the same as the owner page in steps 2 and 3 of DEPLOY.md, with Foundry.

**Wallets.** Here a separate deployer wallet pays the fee to create the contract. It can be a throwaway with a few cents of ETH on Base. Only the owner wallet's public address is needed.

**Key safety.** Store the deployer key in Foundry's encrypted keystore. This command asks for the key and a password and keeps both out of your shell history:

```
cast wallet import splatz-deployer --interactive
```

Use it with `--account splatz-deployer`. The other way, `--private-key 0x...`, leaves the key in your shell history. Only do that with a throwaway key.

Set what the deploy script needs:

```
export OWNER_ADDRESS=0xYourOwnerPublicAddress
export BASE_URI=https://your-final-site-address/meta/
export PROVENANCE=$(node -p "require('../assets/provenance.json').provenance")
```

| Variable | Meaning |
|---|---|
| `OWNER_ADDRESS` | Public address of the owner wallet. |
| `BASE_URI` | The site address plus `/meta/`. It must start with `https://` (or `ipfs://`), end with a slash and have no spaces. The owner page accepts `https://` only, so an `ipfs://` address needs this route. |
| `PROVENANCE` | The fingerprint of all card files, from `assets/provenance.json`. |
| `PRICE_WEI` | Optional. A whole number of wei, not ETH. The default is `300000000000000`, which is 0.0003 ETH. |

The script stops if the owner is the zero address, the base URI is not a web address that ends with a slash, or the provenance is empty.

It also stops if `PRICE_WEI` is set to anything other than a whole number of wei between 0.000001 ETH and 0.1 ETH. Typing `0.0003` stops the script. It does not fall back to the default. To leave the price at the default, do not set `PRICE_WEI` at all (`unset PRICE_WEI`). Check the `price (wei)` line the script prints.

Rehearsal on Base Sepolia. Dry run first, nothing is sent, then deploy:

```
forge script script/Deploy.s.sol:Deploy --rpc-url https://sepolia.base.org

forge script script/Deploy.s.sol:Deploy \
  --rpc-url https://sepolia.base.org \
  --account splatz-deployer \
  --broadcast
```

The output prints `SplatzMachine deployed at: 0x...`. Save it and publish the source (below) with `--chain base-sepolia`.

Base mainnet, only after the rehearsal works:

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

Then publish the source and go on with step 4 of DEPLOY.md.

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
      0xOwnerAddress "https://your-final-site-address/meta/" 300000000000000 \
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
cast send $MACHINE "setBaseURI(string)" "https://new-host/meta/" --rpc-url https://mainnet.base.org --account splatz-owner
```

`setBaseURI` is only for moving the card files to a new address. The new value must end with a slash. The contract refuses one that does not.

`setPrice` takes wei and refuses zero. After a price change the site drops the "about 50 cents" note by itself. To bring the note back at the new price, set `VITE_FIFTY_CENT_PRICE_ETH` to the new price in Cloudflare and redeploy the site.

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
