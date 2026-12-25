import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

export default defineConfig({
  base: '/lti-sys-calc/',
  build: { modulePreload: { polyfill: false } },
  plugins: [
    {
      // MathLive asks for its notice to travel with every copy.
      name: 'publish-license-notices',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'licenses/mathlive.txt',
          source: readFileSync(new URL('./node_modules/mathlive/LICENSE.txt', import.meta.url), 'utf8'),
        });
      },
    },
  ],
});
