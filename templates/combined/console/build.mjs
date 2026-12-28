import { build } from 'esbuild';

await build({
  entryPoints: ['console/index.jsx'],
  outfile: 'public/console.js',
  bundle: true,
  minify: true,
  format: 'esm',
  jsx: 'automatic',
  target: 'es2022',
  define: {
    'process.env.NODE_ENV': '"production"',
    'import.meta.env.VITE_FAUCET_API_BASE': '"https://faucet.stapleport.com/v1"',
  },
});
