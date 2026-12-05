// Ports and addresses the test harness uses. Change them with environment variables if they clash.
export const ANVIL_PORT = Number(process.env.E2E_ANVIL_PORT || 8546);
export const LIVE_PORT = Number(process.env.E2E_LIVE_PORT || 4610);
export const PREVIEW_PORT = Number(process.env.E2E_PREVIEW_PORT || 4611);
export const RPC_URL = `http://127.0.0.1:${ANVIL_PORT}`;
export const LIVE_URL = `http://127.0.0.1:${LIVE_PORT}`;
export const PREVIEW_URL = `http://127.0.0.1:${PREVIEW_PORT}`;
export const CHAIN_ID = 31337;
export const HEADERS_PORT = Number(process.env.E2E_HEADERS_PORT || 4612);
// The test build of the owner page that can create a machine on anvil. No contract address, an https site address.
export const DEPLOY_PORT = Number(process.env.E2E_DEPLOY_PORT || 4613);
export const DEPLOY_URL = `http://127.0.0.1:${DEPLOY_PORT}`;
export const DEPLOY_SITE_URL = 'https://splatz.example';
// A build set up like the finished site on Base mainnet. Its owner page must never offer the panel.
export const MAINNET_PORT = Number(process.env.E2E_MAINNET_PORT || 4614);
export const MAINNET_URL = `http://127.0.0.1:${MAINNET_PORT}`;
// The same test build, with a complete IPFS record of the card files (a stand-in made in global-setup.mjs).
export const DEPLOY_IPFS_PORT = Number(process.env.E2E_DEPLOY_IPFS_PORT || 4615);
export const DEPLOY_IPFS_URL = `http://127.0.0.1:${DEPLOY_IPFS_PORT}`;
// The two made up folder CIDs of that stand-in, and where its files are.
export const FIXTURE_META_CID = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi';
export const FIXTURE_IMG_CID = 'bafybeicsof25lrr2433nnwzqdvdn3wn5mifrhjc3exmejpugmrxkd2ff3e';
export const FIXTURE_DIR = '.e2e/ipfs-assets';
