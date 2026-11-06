# Testing

How we test the website, the API and the worker.

## Commands

- Server, from `server/`: `npm run lint`, `npm run typecheck`, `npm test`.
- Website, from `apps/web/`: `npm run lint`, `npm run typecheck`, `npm run test:e2e`, `npm run build`. Stop `npm run dev` before `npm run build`.
- No test calls the real Gemini API.
- Server tests need the local Postgres running for the database tests. Check the `skipped` count at the end: without Postgres they all skip, and the rest still passes.
- Website tests mock the API, so they don't need the server running.
