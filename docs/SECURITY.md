# Security model

- Use TestForge for applications you own or have explicit permission to test. A local environment requires an affirmative authorization field.
- The API is for a trusted single-user machine. It binds to loopback by default, validates Host and Origin, rejects cross-site browser requests, and serves fixed asset and artifact routes. Compose publishes the dashboard on host loopback.
- Targets use explicit IPv4 loopback origins and ports. Browser HTTP requests are scoped to the configured origin, redirects are blocked, and service workers and WebSocket connections are disabled. These Playwright controls are intended for trusted local sites. A hosted deployment requires process and network isolation, DNS and connection-time egress controls, and authentication.
- Discovery makes passive GET/HEAD requests. Click, fill, select and write requests require per-run approval. Choose local test instances whose read routes are safe to visit.
- Use synthetic data. Console and network evidence records error classes, resource types and statuses. Downloadable Playwright traces retain action timing and omit request data, page content and call arguments. Browser video and screenshots can contain visible page data. Failure screenshots mask input and editable controls. Keep the data directory private and review files before sharing.
- The app executes only schema-validated steps with fixed Playwright behavior. It does not accept arbitrary scripts, import browser profiles or persist authentication state between cases.
