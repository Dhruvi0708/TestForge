# TestForge

Find bugs before your users do.

TestForge is a local-first browser QA workbench. Discover routes and controls in a trusted local application, review generated tests, run them in Chromium, Firefox and WebKit, and investigate failures from real execution events.

**Beta candidate `v0.1.0-beta.1`** · [Installation](docs/INSTALLATION.md) · [Release notes](CHANGELOG.md) · [CI status](https://github.com/Dhruvi0708/TestForge/actions)

[Download the TestForge project report (PDF)](https://raw.githubusercontent.com/Dhruvi0708/TestForge/main/docs/TestForge-Project-Report.pdf)

![TestForge showing a reproducible fixture failure and its recorded evidence](docs/screenshots/fixture-failure.png)

## Start locally

Requires Node.js 24+.

```sh
npm ci
npx playwright install chromium firefox webkit
npm run build
npm start
```

On Linux, use `npx playwright install --with-deps chromium firefox webkit` to install browser system dependencies. Open [the TestForge dashboard](http://127.0.0.1:3470).

Run `npm run fixture` in another terminal to serve the demo at [127.0.0.1:3471](http://127.0.0.1:3471). Run `npm run cli -- demo` to create the demo project, crawl the fixture and generate draft tests. You can also perform these steps from the dashboard.

1. In **Tests**, review and approve `Availability · /products`, `Availability · /missing-help`, `Console · /dashboard` and `Network · /dashboard`.
2. On **Runs**, select the fixture environment and those four tests. Keep all three browsers selected and queue the run.
3. The product page should pass. The missing help page returns 404, and the dashboard logs an error and calls an API that returns 503.
4. Expand a failing result to inspect its timeline and download the screenshot, trace or Markdown report. Use **Export** in the test library to download an executable Playwright spec. Put the spec in a Playwright project's test directory and set `TESTFORGE_URL=http://127.0.0.1:3471` before running it.

Approve form scenarios after confirming their expected constraints. Enable interactions when executing a suite with fill, select or click steps. Use synthetic form data and trusted local environments.

## CLI and verification

```sh
npm run cli -- projects
npm run cli -- show PROJECT_ID
npm run cli -- run PROJECT_ID ENVIRONMENT_ID TEST_ID chromium,firefox,webkit
npm run cli -- cancel JOB_ID
npm run lint
npm run typecheck
npm run build
npm test
npm run test:e2e
```

`docker compose up --build` starts the dashboard and fixture in a shared container network namespace. Use the same fixture URL from within TestForge. The SQLite database and artifacts are stored under `DATA_DIR` (default `data`). Use the values in [the environment example](.env.example) as shell or container environment variables.

## Scope

TestForge is designed for one local operator testing trusted, authorized loopback sites. [Security model](docs/SECURITY.md) · [Architecture](docs/ARCHITECTURE.md) · [Feature tracker](docs/FEATURE_TRACKER.md) · [Next steps](docs/NEXT_STEPS.md)

Use the [advanced testing guide](docs/ADVANCED_TESTING.md) for API collections, visual baselines, accessibility scans, portable suite exports, investigation and CI quality gates.

Try the [Live Playground](https://testforge-live-playground.onrender.com/) to discover the bundled fixture, generate tests, and run Chromium, API, accessibility, and visual checks. The Free instance can take about a minute to wake up and supports one visitor session at a time.

The [Recorded Playground](https://dhruvi0708.github.io/TestForge/) lets you explore real fixture results and scrub a failure timeline without launching a job. To host your own instance, see the [deployment guide](docs/PLAYGROUND.md).

For a short portfolio walkthrough, [run the demo with the fixture](docs/DEMO.md). See the [contribution guide](CONTRIBUTING.md) or [troubleshooting](docs/TROUBLESHOOTING.md).
