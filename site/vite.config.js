import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import { ipfsRecordCheck } from '../scripts/lib/cardset.mjs';

// Where the card set is. SPLATZ_ASSETS_DIR and SPLATZ_IPFS_FILE point somewhere else, for the automated tests and the
// rehearsal only (scripts/check-build-env.mjs refuses both in the real build).
const assetsDir = () => process.env.SPLATZ_ASSETS_DIR || join(process.cwd(), '..', 'assets');

// The card fingerprint written by "npm run build:assets". The owner page shows it, read only, and sends it
// when the owner creates the machine. Empty when the file is missing, so the page refuses to create one.
function readProvenance() {
  const file = join(assetsDir(), 'provenance.json');
  if (!existsSync(file)) return '';
  const value = String(JSON.parse(readFileSync(file, 'utf8')).provenance || '');
  return /^0x[0-9a-fA-F]{64}$/.test(value) ? value.toLowerCase() : '';
}

// The IPFS folders the card files were uploaded to (scripts/ipfs-upload.mjs writes assets/ipfs.json), checked
// against the card files and the fingerprint with the same rules as the real build. Used in production: the owner
// page fills the card files address from it, checks the gateways against its sha256 values, and on Base refuses to
// create a machine unless it is there and ready.
function readIpfs() {
  return ipfsRecordCheck({ assetsDir: assetsDir(), ipfsFile: process.env.SPLATZ_IPFS_FILE || undefined }).embed;
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  // SITE_URL is the same variable the asset build uses, so one setting covers both.
  const siteUrl = (env.VITE_SITE_URL || process.env.SITE_URL || '').replace(/\/+$/, '');
  return {
    define: {
      __BUILD_SITE_URL__: JSON.stringify(siteUrl),
      __BUILD_PROVENANCE__: JSON.stringify(readProvenance()),
      // Production: the IPFS record of the card files (see readIpfs above). Empty when there is none.
      __BUILD_IPFS__: JSON.stringify(readIpfs()),
      // Rehearsal builds only (scripts/rehearse.mjs). The real build refuses it in scripts/check-build-env.mjs.
      __BUILD_REHEARSAL_RPC__: JSON.stringify(process.env.VITE_REHEARSAL_RPC_URL || env.VITE_REHEARSAL_RPC_URL || ''),
      // Test builds only (site/e2e/global-setup.mjs). The real build refuses it in scripts/check-build-env.mjs.
      __BUILD_ALLOW_ANVIL__: JSON.stringify((process.env.VITE_DEPLOY_ALLOW_ANVIL || env.VITE_DEPLOY_ALLOW_ANVIL) === '1'),
    },
    plugins: [{
      // Social previews want a full address for the image when one is known.
      name: 'site-url',
      transformIndexHtml: (html) => html.replaceAll('__SITE_URL__', siteUrl),
    }],
    build: {
      outDir: 'dist',
      target: 'es2020',
      rollupOptions: { input: { main: 'index.html', admin: 'admin.html' } },
    },
  };
});
