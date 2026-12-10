import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';

/** The `/src` files that exist, for the dev server only: a stack frame naming any other file is dropped. */
const sourceFiles = () => readdirSync('src', { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile() && /\.(?:ts|tsx|js|jsx)$/.test(entry.name))
  .map(entry => `/${entry.parentPath}/${entry.name}`.replaceAll('\\', '/'));

export default defineConfig(({ command }) => {
  const buildId = command === 'build' ? randomUUID() : 'development';
  return {
    define: { __MASTER_BOARD_BUILD_ID__: JSON.stringify(buildId), __MASTER_BOARD_SOURCE_FILES__: JSON.stringify(command === 'serve' ? sourceFiles() : []) },
    plugins: [react(), {
      name: 'master-board-i18n-split',
      enforce: 'pre',
      resolveId(source, importer) {
        if (source === './sync-fallback' && importer?.replaceAll('\\', '/').endsWith('/src/i18n/index.tsx')) {
          return importer.replace(/index\.tsx$/, 'sync-fallback.browser.ts');
        }
        return null;
      },
    }, {
      name: 'master-board-build-id',
      generateBundle() { this.emitFile({ type: 'asset', fileName: 'build.json', source: JSON.stringify({ buildId }) }); },
    }],
    server: {
      host: '127.0.0.1',
      port: 5176,
      strictPort: true,
      proxy: { '/api': `http://127.0.0.1:${process.env.MASTER_BOARD_API_PORT ?? '47831'}` },
    },
    build: { outDir: 'dist' },
  };
});
