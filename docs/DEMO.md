# Portfolio demo

1. Start TestForge and the fixture. Run `npm run cli -- demo` to discover routes and seed reviewable draft tests.
2. Review `Availability · /products` and `Availability · /missing-help`. Approve them and queue a run in all three browser engines.
3. Open the failed help result. Scrub the recorded timeline, inspect the HTTP 404 and download the report. Export the approved smoke suite for an independent Playwright run.
4. Open API Studio and run a GET collection against `/api/health`. Then scan `/quality-example` for its intentional missing image alternative text.

![API Studio showing a real fixture response with a passing status check](screenshots/api-studio.png)

## Portfolio bullets

- Built a local-first QA workbench that turns discovered routes into reviewable Playwright scenarios and compares executions across Chromium, Firefox and WebKit.
- Implemented process-crash recovery that preserves committed results, resumes queued jobs and reconciles incomplete browser artifacts with SQLite.
- Shipped API, visual and accessibility checks with reusable suites, downloadable evidence and CI quality gates.
