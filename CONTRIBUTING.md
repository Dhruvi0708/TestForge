# Contributing

Use Node.js 24+ and install the committed dependency versions with `npm ci`. Install Chromium, Firefox and WebKit with `npx playwright install chromium firefox webkit`. On Linux, add `--with-deps` if browser system packages are missing.

Use the included fixture or a local application you are authorized to test. Keep test and screenshot data synthetic. Describe the observed behavior, expected behavior, OS, browser and steps to reproduce in a pull request. Attach redacted evidence where it helps.

```sh
npm run lint
npm run typecheck
npm run build
npm test
npm run test:e2e
```

Linux can run the headed recorder check with `TESTFORGE_VERIFY_HEADED=1 xvfb-run -a npm test`. The release matrix also exercises Compose on Linux. Keep the architecture local-first and add regression coverage for changes to recovery, permission boundaries or artifact handling.
