# Core

Settings, database connection and logging that everything else uses.

## Settings

Read from `server/.env`. A real environment variable wins over the file.

| Setting | Default | Used by |
|---|---|---|
| `GEMINI_API_KEY` | none, required | worker |
| `DATABASE_URL` | none, required | API, worker, migrate |
| `API_ADDR` | `127.0.0.1:8080` | API |
| `WEB_ORIGIN` | `http://127.0.0.1:3000` | API. With the default, `http://localhost:3000` is allowed too |
| `LOG_LEVEL` | `info` | API, worker: `debug`, `info`, `warn` or `error` |
| `TOTAL_DAILY_CAP` | `0` | API: new jobs all students together may start each day, India time. 0 means no cap |
| `SAMPLE_VIDEO_ID` | none | API: the video `GET /v1/sample` serves. Load its note with `npm run sample` |
| `YTDLP_COOKIES` | none | Worker: path to a browser cookies.txt passed to yt-dlp, so YouTube doesn't block it as a bot. Never commit the file |

A program won't start without what it needs. The error names the setting and never prints a value.

## Database

- `openDatabase` connects with the driver `pg`. TLS comes from the URL.
- Supabase, direct or session pooler: add `?sslmode=require`.
- Supabase transaction pooler (port 6543): the same `?sslmode=require`. That pooler can't keep prepared statements, and we don't use any.

## Logging

- Our own small logger in `log.ts`: readable `key=value` text on stderr. Nest's own messages go through it too.
- `withLog(fields, fn)` adds fields to every line logged inside `fn`, and `addLogFields` adds more on the way. That's how every line about a job carries `video_id`, `job_id` and `step`, and every request line carries `request_id`, without passing them by hand.
- Levels: `debug` for each Gemini call and skipped steps, `info` for normal progress, `warn` for retries, failed checks and partial jobs, `error` for failed steps and requests.
- Never logged: the API key, database URLs or passwords, students' passwords, session tokens and cookies, request bodies, full transcripts, full prompts.
