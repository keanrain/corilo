import { build, transform } from 'esbuild';
import { readFile } from 'node:fs/promises';
const pkg = JSON.parse(await readFile(new URL('./package.json', import.meta.url)));
// Reproduce the pinned Harness lazy-CJS contract; React/store identities come
// from the shell's frozen platform table, never a second bundled runtime.
const result = await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: ['client/index.jsx'], outfile: 'lib/client.js', bundle: true,
  format: 'cjs', platform: 'browser', target: 'es2022',
  loader: { '.css': 'text' },
  // CSS is embedded as text; minify it first (esbuild's text loader does not).
  plugins: [{ name: 'minify-css-text', setup(b) {
    b.onLoad({ filter: /\.css$/ }, async (a) => {
      const { code } = await transform(await readFile(a.path, 'utf8'), { loader: 'css', minify: true });
      return { contents: code, loader: 'text' };
    });
  } }],
  minify: true, legalComments: 'eof',
  define: { 'process.env.NODE_ENV': '"production"' },
  metafile: true,
  external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/dsh-client-store'],
  banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(pkg.name)},factory:(require)=>{var module={exports:{}};var exports=module.exports;` },
  footer: { js: 'return module.exports;}});' },
});
if (process.env.BUNDLE_META) await (await import('node:fs/promises')).writeFile(process.env.BUNDLE_META, JSON.stringify(result.metafile));
