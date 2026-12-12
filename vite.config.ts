import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  base: '/',
  plugins: [vue()],
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts', 'src/**/*.vue'],
      exclude: ['src/**/*.d.ts'],
      reporter: ['text-summary', 'html'],
      thresholds: {
        'src/router/index.ts': { lines: 50 },
        'src/stores/appStore.ts': { lines: 20 },
        'src/views/OAuthConsentView.vue': { lines: 10 },
        'src/views/app/TasksView.vue': { lines: 10 }
      }
    }
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three')) {
            return 'three';
          }
        }
      }
    }
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '^/api/': {
        target: 'http://127.0.0.1:4000',
        changeOrigin: true
      },
      '^/s(?:/|$)': {
        target: 'http://127.0.0.1:4000',
        changeOrigin: true
      },
      '^/p$': {
        target: 'http://127.0.0.1:4000',
        changeOrigin: true
      },
      '^/tracker\\.js$': {
        target: 'http://127.0.0.1:4000',
        changeOrigin: true
      }
    }
  }
});
