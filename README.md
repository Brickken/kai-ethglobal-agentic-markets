# Kai public demo

GitHub Pages serves `/docs` from this branch. The read-only Hedera demo uses the shared contract ABIs and mandate reasons from Kai source commit `eebcf85330a9a43142d38ba902d7b61c4ea582d8`.

To rebuild, copy `pages-demo/` from this branch into a checkout of that source commit, install the monorepo dependencies, and run this command from the monorepo root.

```sh
NODE_PATH="$PWD/apps/web/node_modules" pnpm dlx esbuild@0.28.2 pages-demo/app.ts --bundle --platform=browser --target=es2022 --format=esm --minify --outfile=pages-demo/app.js
```

Copy the result into this branch's `docs/app.js`. The static HTML and CSS are already in `docs/`.
