# Advanced testing

Start the dashboard and fixture as described in the README. Connect an environment to the fixture on port 3471.

## API Studio

Create a collection and save a request such as the following. The fixture intentionally echoes its inputs so you can verify the configured schema and inspect how TestForge reports results.

```json
[
  {
    "name": "Fixture health",
    "method": "GET",
    "path": "/api/health",
    "query": { "mode": "{{MODE}}" },
    "expect": {
      "status": 200,
      "maxMs": 1500,
      "schema": {
        "type": "object",
        "required": ["ok"],
        "properties": { "ok": { "type": "boolean" } }
      }
    }
  }
]
```

In **Environments → API variables**, set `MODE` to `{"kind":"value","value":"demo"}`. For credentials, set a server process variable such as `TESTFORGE_SECRET_FIXTURE_TOKEN` and map `SESSION_TOKEN` to `{"kind":"secret","value":"TESTFORGE_SECRET_FIXTURE_TOKEN"}`. Use `"Authorization": "Bearer {{SESSION_TOKEN}}"`. Response bodies and credential values are excluded from run history. Schema assertions accept JSON Schema types, object properties, required keys, additional properties and array items. Write methods need approval on each run.

## Visual and accessibility checks

Scan `/quality-example` in **Visual & A11y**. Approve the first visual capture, then repeat to compare against that baseline. The threshold is the maximum percentage of changed pixels after anti-aliasing is excluded. An approved baseline is specific to its environment, origin, path, browser and viewport. Each run records the baseline version it used.

Run the accessibility scan on the same path to find the fixture's missing image alternative text. Open the result for affected selectors and remediation or download the JSON report. Axe identifies automated violations and flags rules needing manual review.

## Investigation and authoring

**Insights** compares repeated attempts with the same definition, environment, browser and settings. Mixed outcomes are evidence of inconsistency, and can reflect changes in the target application. **Browser Battle** compares the latest attempts within a run. A suggested locator matched one visible control in the failed page. Applying it saves a draft for review and leaves the failed run intact.

Failure analysis works offline. Set `TESTFORGE_AI_PROVIDER` to `ollama` or `openai-compatible`, set `TESTFORGE_AI_MODEL` and configure `TESTFORGE_AI_URL`. Remote providers require an HTTPS chat-completions endpoint and `TESTFORGE_AI_KEY`. The OpenAI-compatible adapter also accepts an explicit IPv4 loopback HTTP endpoint for local providers, such as Ollama's `http://127.0.0.1:11434/v1/chat/completions`. Native Ollama defaults to `http://127.0.0.1:11434/api/chat`. The UI requests consent before sending allowlisted diagnostic metadata. Run `node scripts/check-ai.mjs` with your configured environment to verify the adapter using synthetic metadata. [Ollama chat contract](https://docs.ollama.com/api/chat), [Chat Completions contract](https://developers.openai.com/api/reference/resources/chat)

**Draft from instructions** recognizes commands like `Visit /products`, `Wait for testid "product-list"`, `Expect URL /products`, `Click button "Sign in"`, and `Expect no console errors`. Use one command per line and review the saved structured steps before approving.

Use **Tests → Record browser interactions** on a desktop to open a dedicated Chromium session. After explicitly authorizing actions, interact with a trusted loopback app using synthetic data. Finish the session to create an editable draft. The recorder captures supported clicks, form changes and same-origin navigations in the primary window. Credential-like fields are skipped. Close or finish the session within two minutes.

## CI quality gates

Use `npm run cli -- show PROJECT` to find IDs. Run the API and app on the same runner, and preserve stdout as a report.

```sh
npm run --silent cli -- api PROJECT ENV COLLECTION --format=junit > api.xml
npm run --silent cli -- a11y PROJECT ENV /products chromium --format=json > a11y.json
npm run --silent cli -- visual PROJECT ENV /products chromium --format=json > visual.json
```

CLI exits are 0 for a passing run, 1 for unmet checks or a missing baseline, 2 for execution or configuration errors, and 3 for cancellation. A visual quality gate requires a previously approved baseline in the runner's TestForge data directory.

For a portable browser gate, export an approved suite as a ZIP and extract it into `testforge-suite/` in the repository that runs the target application. After starting that application on loopback, use these GitHub Actions steps.

```yaml
- name: Run exported TestForge suite
  working-directory: testforge-suite
  env:
    TESTFORGE_URL: http://127.0.0.1:3471
    PLAYWRIGHT_JUNIT_OUTPUT_FILE: report.xml
  run: |
    npm install
    npx playwright install --with-deps chromium firefox webkit
    npm test -- --reporter=line,junit
- name: Upload suite report
  if: always()
  uses: actions/upload-artifact@v4
  with:
    name: testforge-suite-report
    path: testforge-suite/report.xml
```

Use the main dashboard's artifact retention controls to preview and remove evidence older than a chosen age. Run history and approved baseline captures are retained.
