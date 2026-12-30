import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function cleanEnvValue(val) {
  return String(val || '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .trim();
}

function normalizeBuildSupabaseUrl(raw) {
  let cleaned = cleanEnvValue(raw);
  if (!cleaned) return '';
  if (!/^https?:\/\//i.test(cleaned) && /^[a-z0-9-]+\.supabase\.(co|in)/i.test(cleaned)) {
    cleaned = `https://${cleaned}`;
  }
  try {
    const u = new URL(cleaned);
    const dashMatch = /^\/dashboard\/project\/([a-z0-9]+)/i.exec(u.pathname);
    if (u.hostname === 'supabase.com' && dashMatch) {
      return `https://${dashMatch[1]}.supabase.co`;
    }
    if (/\.supabase\.(co|in)$/i.test(u.hostname) || /\/(rest|auth|storage|functions|realtime)\/v1\/?$/i.test(u.pathname)) {
      return u.origin;
    }
    return u.href.replace(/\/+$/, '');
  } catch {
    return cleaned.replace(/\/+$/, '');
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const basePath =
    cleanEnvValue(env.BASE_PATH) || (process.env.GITHUB_ACTIONS ? './' : '/');

  const publicSupabaseUrl = normalizeBuildSupabaseUrl(
    env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || ''
  );
  const publicSupabaseAnonKey = cleanEnvValue(
    env.SUPABASE_ANON_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY || ''
  );
  const publicTurnUrl = cleanEnvValue(env.TURN_URL);
  const publicTurnUser = cleanEnvValue(env.TURN_USER);
  const publicTurnPass = cleanEnvValue(env.TURN_PASS);

  return {
    base: basePath,
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error) {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    define: {
      'process.env.IS_PREACT': JSON.stringify('false'),
      'import.meta.env.SUPABASE_URL': JSON.stringify(publicSupabaseUrl),
      'import.meta.env.SUPABASE_ANON_KEY': JSON.stringify(publicSupabaseAnonKey),
      'import.meta.env.TURN_URL': JSON.stringify(publicTurnUrl),
      'import.meta.env.TURN_USER': JSON.stringify(publicTurnUser),
      'import.meta.env.TURN_PASS': JSON.stringify(publicTurnPass),
    },
    build: {
      outDir: 'dist',
      assetsDir: 'assets',
      emptyOutDir: true,
      sourcemap: false,
      target: 'es2022',
    },
    server: {
      allowedHosts: true,
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
