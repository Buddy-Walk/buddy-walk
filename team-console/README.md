# Team console

The internal site where the team reviews and retries Trials and checks usage.
It is a TanStack Start app that runs on Cloudflare Workers behind Cloudflare Access.
See ADR 0004 (`docs/adr/0004-team-console-on-cloudflare-workers-behind-access.md`) for why, and `CONTEXT.md` for the terms.

## Tooling

- [Vite+](https://viteplus.dev) (`vp`) runs dev, build, format, lint, type checks and tests.
  It is pinned to an exact version in `package.json`.
- bun is the package manager, set through `devEngines`, with `bun.lock` committed.
  The app never runs on the bun runtime: dev and production both run on workerd through `@cloudflare/vite-plugin`.
- Tailwind v4 and shadcn/ui for styling (`bunx shadcn@latest add <component>` adds components).
- TanStack Query owns server data.
  Route loaders call `context.queryClient.prefetchQuery(...)` and components read the same query with `useQuery`, so a failed load shows inline beside the page's controls.

## Run

```bash
bun install
bun run dev
```

`bun run dev` runs `vp dev` under `infisical run --env=dev --path=/team-console`, so the dev secrets reach workerd.
Without Infisical, `vp dev --port 3000` still starts, but loading data fails because `API_BASE_URL` is not set.

## Local stack

`bun run stack` runs the console against a throwaway mobile/server with seeded Trials, to see a change working.
It starts mongod with its data in `.stack/`, loads `scripts/seed-trials.ts` and `scripts/seed-usage.ts`, then starts mobile/server and `vp dev`, and stops them all on Ctrl-C.
The seeds hold one of each case the console handles, including Trials saved in older shapes; add one there when a change needs a new case.
`.stack/` keeps each process's log, and `.stack/env` holds `API_BASE_URL`, `ADMIN_TOKEN` and `MONGO_URI` for tools run beside the stack.
The stack blanks the Last Meters API keys so a retry can never spend money, which leaves retries off there.
It needs `mongod` and `mongoimport` on the PATH and mobile's dependencies (`npm ci` in `mobile/`).

## Test and check

```bash
vp check      # format, lint and type checks
vp test       # Vitest
bun run e2e   # Playwright, against the local stack
```

CI runs `vp check`, `vp test` and `vp build` on every PR that touches `team-console/` (`.github/workflows/check.yml`).
`vp check --fix` formats and applies lint fixes.
Vitest covers plain modules in Node, so the Cloudflare plugin is left out when it runs.
Lint also runs the console's own rules in `lint/plugin.ts`, which have their tests beside them.

`bun run e2e` starts the local stack on port 3100 and runs `e2e/` in Playwright's Chromium (`bunx playwright install chromium`).
A test also fails on any page or console error it doesn't list in `allowedErrors`, since React reports some crashes only to the console.

## Secrets

| Name           | What it is                                                        |
| -------------- | ----------------------------------------------------------------- |
| `ADMIN_TOKEN`  | Sent to mobile/server as `x-admin-token`, only from the server.   |
| `API_BASE_URL` | mobile/server's base URL: local in dev, production when deployed. |

Values live in Infisical, in the `/team-console` folder of the `buddy-walk` project, with `dev` and `prod` environments.
The project holds the whole repo's secrets, so every command here reads only that folder.
Production gets them through an Infisical Secret Sync to the Worker.
Previews don't read the Worker's secrets, so they get them from the Previews Base config, which the sync can't reach.
After changing a value in Infisical, copy the `prod` values into it:

```bash
infisical export --env=prod --path=/team-console --format=dotenv | bunx wrangler preview base-config secret bulk
```

Only Previews created after that pick up the new values.
For an existing Preview, also run `bunx wrangler preview secret bulk --name <branch>` with the same input.

Locally, `infisical run` sets them as process env, and workerd reads them because `wrangler.jsonc` lists them under `secrets.required`.
`.env.example` lists the names; real env files are gitignored.

Only server functions and server routes may read secrets (`import { env } from "cloudflare:workers"`).
The browser never sees `ADMIN_TOKEN`.

After changing `wrangler.jsonc`, run `bun run cf-typegen` to regenerate `worker-configuration.d.ts`.

## Google Maps key

A Trial's page shows the store entrance that Last Meters found, live from Google's [Maps Embed API](https://developers.google.com/maps/documentation/embed/get-started).
That API is free but needs a key.
Without one, the page only links to Google Maps.

`VITE_GOOGLE_MAPS_EMBED_KEY` is not a secret: Vite builds it into the pages, so every browser that opens them gets it.
Never use mobile/server's key for it.
In the team's Google Cloud project, turn on the Maps Embed API and create a key that allows only that API, and only the websites `*.buddywalk.workers.dev/*`.
Then add it in Cloudflare, in the Worker's **Settings** > **Build** > **Build variables and secrets**.
Production and previews have it from their next build.

## Deploy

Workers Builds deploys the `Buddy-Walk/buddy-walk` repo with `team-console` as the root directory.
A push to `main` deploys production to the `workers.dev` URL, and other branches get preview URLs.
Cloudflare Access protects both, letting in members of the `Buddy-Walk` GitHub org.

Workers Builds runs `bun run build`, then `bunx wrangler deploy` on `main` or `bunx wrangler preview` on other branches.
Each branch gets its own Preview, which needs the `previews` block in `wrangler.jsonc`.
Branch builds can't use `bunx wrangler versions upload`: with Previews on, the build runs under the Preview's ID rather than the Worker's, and wrangler rejects the upload.

`bun run deploy` builds and deploys by hand with wrangler, if Workers Builds is unavailable.
