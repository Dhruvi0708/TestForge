# Fixture benchmark

Run `npm run --silent benchmark` with Chromium installed. The script starts the local fixture, creates an isolated temporary data directory, measures the listed operations and removes its data when finished.

Measured on Windows x64 build 26300 with an Intel Core i5-11400H, 12 logical CPUs available, 15.7 GiB RAM, Node.js 24.13.1 and Playwright 1.59.1. Browser timings include launch and shutdown. Database and report timings use synthetic local records.

| Operation | Dataset | Samples | Median | Min–max |
| --- | --- | ---: | ---: | ---: |
| Website discovery | 6 pages, depth 2, limit 15 | 3 | 747.073 ms | 714.793–783.492 ms |
| Draft generation | 72 drafts from the same crawl | 21 | 0.338 ms | 0.272–5.674 ms |
| Browser case | One Chromium navigation to `/products` | 3 | 187.054 ms | 177.400–188.853 ms |
| Concurrent cases | Three separate Chromium cases per batch | 3 | 343.781 ms | 329.828–353.429 ms |
| SQLite history read | 3,000 stored results read and decoded | 21 | 5.607 ms | 5.230–7.778 ms |
| Report rendering | 40 events | 21 | 0.015 ms | 0.011–0.216 ms |
| Retention cleanup | 24 expired files at 16 KiB each | 1 | 29.963 ms | 29.963 ms |

These readings describe the included fixture on one machine. They establish a reproducible baseline for later comparisons.
