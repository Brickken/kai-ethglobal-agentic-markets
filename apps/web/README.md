# Kai dashboard

From the monorepo root, install the workspace and start the dashboard.

```bash
pnpm install --frozen-lockfile
pnpm --filter @kai/web dev
```

Open `http://localhost:3000`. To verify the dashboard, run `pnpm --filter @kai/web lint`,
`pnpm --filter @kai/web typecheck`, and `pnpm --filter @kai/web build`.
