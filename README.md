# Kai public demo

GitHub Pages serves `/docs` from this branch. The guest console uses the shared Kai dashboard shell, windows, themes, and contract interfaces from source commit `eebcf85330a9a43142d38ba902d7b61c4ea582d8`.

To rebuild, copy `pages-demo/` from this branch into a checkout of that source commit, install the monorepo dependencies, and run these commands from the monorepo root.

```sh
KAI_ESBUILD="$(cd apps/web && node -p 'require.resolve("esbuild", { paths: [require.resolve("vitest/package.json")] })')" \
  node pages-demo/build.mjs /tmp/kai-pages-preview
```

Copy the generated HTML, JavaScript, and CSS into this branch's `docs/`. Use the build's `meta.json` to update the third-party notices when dependencies change.
