# Architecture

- The TypeScript dashboard and Tailwind CSS 3.4 compile to static assets served by Fastify.
- Fastify validates operations with Zod. One Node.js process owns the SQLite database and job worker. The schema is versioned through SQLite's `user_version`, with WAL enabled.
- Each run stores immutable copies of the approved test definitions and environment URL. The worker drains persisted jobs FIFO and runs a bounded number of isolated browser cases. A restarted process retains queued jobs and marks interrupted work as failed.
- Playwright discovers pages by breadth-first traversal, extracts observable controls and emits minimal evidence metadata. Declarative rule generation produces drafts and tracks the basis of each assertion.
- The API publishes durable events over SSE. Browser case records link to downloadable reports and artifacts. The dashboard computes analytics from persisted records.
- The fixture listens on a separate loopback port. The CLI uses the same HTTP API as the dashboard.
- API collections, environment variable references, visual baselines, scan results and diagnostic evidence use the existing versioned store. Browser and API jobs share the durable queue. API requests use a bounded direct HTTP client, and browser scans reuse the restricted Playwright context.
- Browser attempts store a test revision and a comparison scope. Failure signatures and step evidence support historical comparisons and reviewable suggestions.
- A separate SQLite owner lock is held for the lifetime of the worker and automatically released on process termination. Startup reconciles staged and published evidence, closes missing attempts on interrupted jobs, and resumes untouched queued browser jobs. Completed results and event writes commit together. Approved baseline versions are recorded in a transaction.
