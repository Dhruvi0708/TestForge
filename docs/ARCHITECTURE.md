# Architecture

- The TypeScript dashboard and Tailwind CSS 3.4 compile to static assets served by Fastify.
- Fastify validates operations with Zod. One Node.js process owns the SQLite database and job worker. The schema is versioned through SQLite's `user_version`, with WAL enabled.
- Each run stores immutable copies of the approved test definitions and environment URL. The worker drains persisted jobs FIFO and runs a bounded number of isolated browser cases. A restarted process retains queued jobs and marks interrupted work as failed.
- Playwright discovers pages by breadth-first traversal, extracts observable controls and emits minimal evidence metadata. Declarative rule generation produces drafts and tracks the basis of each assertion.
- The API publishes durable events over SSE. Browser case records link to downloadable reports and artifacts. The dashboard computes analytics from persisted records.
- The fixture listens on a separate loopback port. The CLI uses the same HTTP API as the dashboard.
