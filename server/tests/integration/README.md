# Integration tests

Tests that run against a real Postgres, because claiming and saving depend on what Postgres does. They never call the real Gemini API or YouTube.

- From `server/`: `npm test` runs these and the unit tests.
- They use the local Postgres from `deploy/compose.yaml`, or `TEST_DATABASE_URL` if set. With neither reachable they skip, and the skip message says why. Check the `skipped` count at the end: it must be 0.
- `DATABASE_URL` is never used, so tests can't reach a real database. Each test makes its own schema and drops it.
- The API tests sign students up through the real routes, each with their own cookies, and send `CF-Connecting-IP` to stand in for the tunnel.
