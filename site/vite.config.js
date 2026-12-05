import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, loadEnv } from 'vite';

// The card fingerprint written by "npm run build:assets". The owner page shows it, read only, and sends it
// when the owner creates the machine. Empty when the file is missing, so the page refuses to create one.
function readProvenance() {
  const file = join(process.cwd(), '..', 'assets', 'provenance.json');
  if (!existsSync(file)) return '';
  const value = String(JSON.parse(readFileSync(file, 'utf8')).provenance || '');
  return /^0x[0-9a-fA-F]{64}$/.test(value) ? value.toLowerCase() : '';
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  // SITE_URL is the same variable the asset build uses, so one setting covers both.
  const siteUrl = (env.VITE_SITE_URL || process.env.SITE_URL || '').replace(/\/+$/, '');
  return {
    define: {
      __BUILD_SITE_URL__: JSON.stringify(siteUrl),
      __BUILD_PROVENANCE__: JSON.stringify(readProvenance()),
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
