# TestForge Live Playground

The playground uses the actual TestForge dashboard and Playwright worker with a disposable fixture workspace. It supports discovery, test generation, Chromium execution, API checks, axe accessibility, and Pixelmatch visual regression. The local beta keeps its own entry point, data directory, and feature set.

## Fixture walkthrough

1. Start a playground session and run Discovery. Generate drafts and approve `Availability · /products` and `Availability · /missing-help`.
2. Queue a Chromium run and open the failing case's evidence. The fixture intentionally returns HTTP 404 for the help page.
3. Run the preloaded API Studio collection. Health passes and Summary returns HTTP 503.
4. Scan `/quality-example` for accessibility issues. Run a visual capture at the same path, approve the Original baseline, switch the fixture version, and compare a second capture.

## Host the live service

Use `Dockerfile.playground` on a Linux container host. Deploy one replica and set `PLAYGROUND_PUBLIC_URL` to the exact HTTPS origin and `PORT` to the platform's service port. Use `/healthz` as the health check. Keep the Linux seccomp startup check enabled and run a smoke test against the assigned public URL before advertising it.

- **Railway** uses [railway.json](../railway.json). Assign the public domain and set the exact URL as an environment variable. Confirm the plan's resource and billing limits before starting the service. [Railway configuration](https://docs.railway.com/config-as-code/reference) · [Railway pricing](https://docs.railway.com/pricing/plans)
- **Render** uses [render.yaml](../render.yaml). The template declares a free service and one visitor slot. Verify that the free instance can launch Chromium and complete the smoke test under its memory and idle limits. [Render Blueprint reference](https://render.com/docs/blueprint-spec) · [Free instance limits](https://render.com/docs/free)

The Linux CI smoke configuration uses two CPU cores and a 1,536 MiB memory ceiling. Start with one visitor slot on smaller hosts. Avoid persistent volumes and multiple replicas. The replay is available as a separate fallback for hosts without a verified browser runtime.

```sh
node scripts/playground-smoke.mjs https://your-verified-playground.example
```

The smoke test starts a disposable session and verifies actual fixture discovery, draft generation, passing and failing Chromium cases, API responses, axe findings and a computed visual diff. The public UI also links to the source-only beta.

## Limits and isolation

- The HTTPS gateway validates its configured host and requires a matching Origin for writes. Session cookies are random, HttpOnly, Secure over HTTPS and SameSite Strict. Each session owns a separate temporary SQLite and artifact directory that expires after 15 minutes.
- The worker can reach only exact bundled fixture resources via a read-only broker. Its Chromium process inherits a Linux seccomp filter that denies network socket families beyond local Unix IPC. The service checks the filter and launches Chromium before opening the public listener. Redirects, WebSockets, credentials, custom API headers and external AI are blocked. Only the bundled, trusted fixture is in scope.
- Admission, request rate, body size, session count, job count, queue depth and job duration have fixed caps. The service defaults to two simultaneous sessions, one active job and one queued job per session, and a 30-second job budget. Playground job history ends with the session.
- Recording, request writes, video, alternate browser engines, and environment editing are available in the authorized local workflow. The hosted public worker uses the bundled fixture only.

## Recorded fallback

The [public recorded replay](https://dhruvi0708.github.io/TestForge/) animates a captured local run. Visitors can browse discovered routes, scrub a real failure timeline, inspect API and accessibility results, and compare captured screenshots. The replay performs no browser execution. Regenerate its files with `node scripts/record-playground.mjs` on a development machine with Chromium installed.

The Linux Docker smoke passed in [GitHub Actions](https://github.com/Dhruvi0708/TestForge/actions/runs/52967497956). The same end-to-end smoke passed against the [public Render Free instance](https://testforge-live-playground.onrender.com/) with one visitor slot.
