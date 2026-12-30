# Troubleshooting

| Symptom | Check |
| --- | --- |
| Browser executable missing on Windows, Linux or macOS | Run `npx playwright install chromium firefox webkit` using the same OS account as TestForge. On Ubuntu, install browser dependencies with `--with-deps`. |
| Dashboard fails to start | Run `npm run build`, then check if port 3470 is already in use or another TestForge process owns the same `DATA_DIR`. A terminated process releases the ownership lock automatically. |
| Target rejected | Use an authorized IPv4 loopback address with an explicit port. Check redirect behavior, local certificate trust if using HTTPS, and the fixture port. |
| A fixture test failed | The missing help page and dashboard API errors are deliberate. Compare them with the passing product page using the demo guide. |
| A case was cancelled after restart | Inspect the job events. Active jobs are interrupted to avoid repeating side effects. Queued non-recording jobs resume after restart. |
| Evidence link is missing | Cleanup and recovery may remove incomplete files or expired evidence. Completed result statuses and approved baseline captures are retained. |
| Model analysis unavailable | Verify the endpoint, installed model and model API key if applicable. Deterministic observations and hypotheses remain available. |
| Docker fixture unreachable from the host | The fixture is available to TestForge within its Compose network namespace. Open port 3470 for the dashboard and use `docker compose logs fixture` for fixture startup errors. |
