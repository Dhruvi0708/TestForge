# v0.1.0-beta.1 release checklist

- Check out the candidate and run `npm ci`, `npm audit`, `npm run lint`, `npm run typecheck`, `npm run build`, `npm test` and `npm run test:e2e`.
- Verify the pushed commit in the [GitHub Actions matrix](https://github.com/Dhruvi0708/TestForge/actions). Each OS must install and exercise all three browsers. Linux includes headed recording and the separate Compose build, browser smoke, orderly shutdown and restart check.
- Review [forced-termination coverage](../tests/recovery.test.mjs), the [security model](SECURITY.md) and [measured fixture performance](BENCHMARKS.md).
- Verify AI contracts and report any missing live coverage. Both adapter formats were exercised against local Ollama with `qwen2.5:1.5b-instruct`. An independent OpenAI-compatible service and remote credentials were outside the live check.
- Review [release notes](../CHANGELOG.md), [installation](INSTALLATION.md), the [fixture walkthrough](DEMO.md) and the [known limitations](TROUBLESHOOTING.md).
- Tag the verified commit as `v0.1.0-beta.1`. The beta is distributed as source. Stable releases and installers require a separate release decision.
