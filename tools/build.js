import { build } from 'esbuild';
// Default baseline always has one representation. Operators may build the staged adaptive
// candidate only after recording the full-quality baseline and reviewing its evidence.
const adaptive = process.env.AEA_VALIDATED_ADAPTATION === '1';
await build({ entryPoints: ['public/app.js'], bundle: true, format: 'esm', minify: true,
  outfile: 'public/assets/app.js', define: { __ADAPTIVE_DELIVERY__: JSON.stringify(adaptive) } });
console.log(`Built browser bundle: ${adaptive ? 'staged adaptive candidate (requires layer/promotion validation)' : 'single-representation baseline'}`);
