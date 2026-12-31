# Feature tracker

| Area | Status |
| --- | --- |
| Foundation | Local Fastify API, typed dashboard, SQLite migration, durable projects and environments, health endpoint |
| Discovery | Same-origin loopback crawl, controls and locators, bounded traversal, 404 and network/console evidence, cancellation, SSE |
| Generation | Rule-based draft scenarios, observed and inferred basis, native required and numeric lower-bound checks, review, standalone export |
| Execution | Structured builder, reusable suites, isolated browser contexts, parallel cases, timeout, read-only retry, rerun and cancellation |
| Investigation | Screenshots and traces for read-only failures, optional video, a scrubber for persisted execution events, sanitized event metadata, downloadable reports |
| Analytics | Pass rate, duration, browser comparison, category counts, route coverage, recent failures and case search |
| Developer setup | Fixture, demo seeding CLI, CI, container setup, MIT license |
| Hosted operation | Out of scope for this local release. See the security model for prerequisites. |
| API Studio | Persistent collections and history, five methods, variable references, timed schema and status checks. Fixture integration tests cover permissions, redaction, redirects and persistence. |
| Visual regression | Pixelmatch comparison, pixel budget, versioned approved captures, diff view and JSON report. Fixture integration tests cover unchanged and changed images, reapproval and restart. |
| Accessibility | axe-core severity, selectors, remediation and JSON reports. Fixture integration test finds the intentional missing alternative text. |
| Suite export | ZIP with scripts, browser projects and setup. Integration test extracts and executes matching scenarios in Chromium and Firefox. |
| History and debugging | Stored signatures, comparable mixed outcomes, Browser Battle, and validated locator suggestions. Fixture tests cover a failure/pass/failure sequence and stale suggestion rejection. |
| Failure investigator | Offline rules and opt-in model analysis. Contract tests cover failure, timeouts, cancellation, consent and redaction. Native and OpenAI-compatible formats passed against live local Ollama with synthetic data. |
| Recorder | Browser actions captured as drafts with credential-field suppression. Integration tests exercise trusted interaction capture and suppression in Chromium. The headed desktop workflow requires a local display. |
| Instructions | Controlled language produces validated drafts. Tests cover valid instructions, rejected inputs and portable asynchronous URL assertions. |
| CLI and reports | API, visual and accessibility commands; JSON/JUnit quality gates; CI report artifacts. Fixture integration tests exercise API CLI success and failure exit codes. |
| Retention | Preview and user-confirmed cleanup for older browser and visual artifacts. Tests protect approved baselines, recent files and active runs. |
| Beta recovery | Forced-process termination tests cover active and queued browser work, SQLite initialization, interrupted baseline changes, screenshot and trace staging, and evidence cleanup. |
| Release verification | OS matrix and Compose smoke gates run on GitHub Actions. Follow the candidate commit in the [release checklist](RELEASE_CHECKLIST.md). |
| Live Playground | Separate fixture-only dashboard and visitor workspaces. Linux Docker CI verified Chromium network lock and real discovery, API, axe and visual checks. Railway/Render deployment definitions are ready for provider verification. |
| Recorded Playground | [Public replay](https://dhruvi0708.github.io/TestForge/) of captured fixture discovery, Chromium results, API assertions, accessibility findings and visual comparison. Verified in Chromium. |
