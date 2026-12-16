import { build, transform } from 'esbuild';
import { copyFile, readFile } from 'node:fs/promises';
const pkg = JSON.parse(await readFile(new URL('./package.json', import.meta.url)));
// Reproduce the pinned Harness lazy-CJS contract; React/store identities come
// from the shell's frozen platform table, never a second bundled runtime.
await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: ['client/index.jsx'], outfile: 'lib/client.js', bundle: true,
  format: 'cjs', platform: 'browser', target: 'es2022',
  loader: { '.css': 'text' },
  plugins: [{
    name: 'minify-css-text',
    setup(b) {
      b.onLoad({ filter: /\.css$/ }, async a => {
        const { code } = await transform(await readFile(a.path, 'utf8'), { loader: 'css', minify: true });
        return { contents: code, loader: 'text' };
      });
    },
  }],
  // Minify the body only: the banner/footer loader wrapper is added after minification.
  minify: true, legalComments: 'eof',
  define: { 'process.env.NODE_ENV': '"production"' },
  external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/dsh-client-store'],
  banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(pkg.name)},factory:(require)=>{var module={exports:{}};var exports=module.exports;` },
  footer: { js: 'return module.exports;}});' },
});
await copyFile(new URL('../../design/forest.css', import.meta.url), new URL('./lib/forest.css', import.meta.url));
