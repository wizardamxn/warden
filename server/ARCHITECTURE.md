# Server

One NestJS project (TypeScript, on Node) that builds two separate programs: the API and the worker. They never call each other; they meet only in the job tables in Postgres (Supabase once deployed). The API never calls the AI.

- `src/api.ts`: answers the website. See [src/api](src/api/ARCHITECTURE.md).
- `src/worker.ts`: runs until stopped, taking jobs and running the [pipeline](src/pipeline/ARCHITECTURE.md).
- `src/migrate.ts`: applies [migrations](migrations/README.md). Run it before the other two.
- `src/sample.ts`: stores a finished note as the [sample lecture](#sample-lecture).
- `src/jobs`: the job tables, each student's library and Revise, and the rules for claiming and saving. See [jobs](src/jobs/ARCHITECTURE.md).
- `src/auth`: accounts, passwords and sessions. See [auth](src/auth/ARCHITECTURE.md).
- `src/limits`: the daily limit and the total cap. See [limits](src/limits/ARCHITECTURE.md).
- `src/core`: settings, database and logging. See [core](src/core/ARCHITECTURE.md).

NestJS wires up the two long-running programs: the API's routes, login guard and error filter, and the services both programs share. The pipeline is plain functions with no Nest in it. SQL is written by hand with the `pg` driver, no ORM.

## Running it

To run everything locally, see [deploy](../deploy/ARCHITECTURE.md). By hand, from `server/`, with Node 24.7 or newer:

```
npm install
npm run build
npm run migrate
npm run api
npm run worker
```

The programs run the built code in `dist/`, so run `npm run build` again after a change. Ctrl+C stops the API and the worker cleanly.

One note by hand, with local files and no database: `npm run worker -- --url <youtube link>`. NEET is the default template; add `--template general` for the other. The long-running worker reads each job's template from the database.

The API now has accounts and limits, but it still binds to 127.0.0.1 by default and isn't ready to be public yet. What's missing is listed in [src/api](src/api/ARCHITECTURE.md#before-going-public).

## Sample lecture

The note anyone can open at `GET /v1/sample` before signing up. It's saved as a finished NEET job, so a student who pastes the same link also gets it at once, with no AI calls.

From `server/`, after the migrations:

```
npm run sample -- --video k7Zb1iOV-ys --note ../apps/web/fixtures/k7Zb1iOV-ys.json
```

Then add `SAMPLE_VIDEO_ID=k7Zb1iOV-ys` to `server/.env` and restart the API.

- `--note` is a `note.json` file, as the worker's `--url` run writes. Its `video_id` must match `--video`, and it needs sections, flashcards and a quiz.
- Running it again replaces the stored note.
- A note has no transcript, so after a NEET prompt version changes, load the sample again rather than letting it be remade.
