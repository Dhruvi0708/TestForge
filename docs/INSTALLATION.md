# Installing TestForge

Install Git and Node.js 24 or newer. Clone the source and check out the beta candidate tag.

```sh
git clone https://github.com/Dhruvi0708/TestForge.git
cd TestForge
git checkout v0.1.0-beta.1
npm ci
```

On Windows PowerShell or macOS Terminal:

```sh
npx playwright install chromium firefox webkit
npm run build
npm start
```

On Ubuntu 24.04:

```sh
npx playwright install --with-deps chromium firefox webkit
npm run build
npm start
```

Open [the local dashboard](http://127.0.0.1:3470). Start `npm run fixture` in a second terminal and run `npm run cli -- demo` in a third. Follow the [demo](DEMO.md) to review drafts and verify a fixture failure.

Configuration uses process environment variables. To load a local `.env` file, start with `node --env-file=.env src/server.mjs`. Use [the example](../.env.example) and keep credentials out of Git. The default data directory is `data/`. Stop TestForge before copying or backing it up so the database and artifact files stay consistent.

For Docker, run `docker compose up --build -d` from the tagged source. The dashboard is published on host loopback. The fixture address inside the shared container namespace is `http://127.0.0.1:3471`. Use `docker compose stop` to preserve the named volume. See [troubleshooting](TROUBLESHOOTING.md) and [AI provider and export setup](ADVANCED_TESTING.md).
