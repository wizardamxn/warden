# Server tests

- `unit/`: no database, no network.
- `integration/`: against a real Postgres. See [integration](integration/README.md).
- `e2e/`: not written yet. See [e2e](e2e/README.md).
- `helpers.ts`: a fake Gemini, and good answers for it to give.

From `server/`: `npm test`. It builds first, then runs with Node's own test runner.
