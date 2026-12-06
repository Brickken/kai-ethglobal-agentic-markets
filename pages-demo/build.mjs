import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { build } = require(process.env.KAI_ESBUILD ?? 'esbuild');
const source = new URL('.', import.meta.url);
const outdir = resolve(process.argv[2] ?? 'pages-demo/dist');

const { metafile } = await build({
  entryPoints: [fileURLToPath(new URL('app.tsx', source))],
  tsconfig: fileURLToPath(new URL('tsconfig.json', source)),
  outdir,
  entryNames: 'app-[hash]',
  jsx: 'automatic',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  metafile: true,
  plugins: [
    {
      name: 'next-webp-asset',
      setup(build) {
        // The shared Kai backdrop expects Next's static image shape.
        build.onLoad({ filter: /\.webp$/ }, async ({ path }) => {
          const image = await readFile(path);
          return {
            contents: `export default { src: "data:image/webp;base64,${image.toString('base64')}" }`,
            loader: 'js',
          };
        });
      },
    },
  ],
});
const entry = Object.entries(metafile.outputs).find(([file, output]) => output.entryPoint && file.endsWith('.js'));
const css = entry?.[1].cssBundle;
if (!entry || !css) throw new Error('Expected the Kai JavaScript and stylesheet bundles.');

const template = await readFile(new URL('index.html', source), 'utf8');
const html = template.replace('./app.js', `./${basename(entry[0])}`).replace('./app.css', `./${basename(css)}`);
await Promise.all([
  writeFile(resolve(outdir, 'index.html'), html),
  writeFile(resolve(outdir, 'meta.json'), JSON.stringify(metafile)),
]);
