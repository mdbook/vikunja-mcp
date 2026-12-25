# Configuration

The server is configured with environment variables. Set them in the `env` object
of your MCP client, or in a `.env` file in the directory the server starts from.
Real environment variables win over `.env`. Changes need a restart.

| Variable | Purpose | Default |
| --- | --- | --- |
| `VIKUNJA_URL` | Full API base URL ending in `/api/v1` | none |
| `VIKUNJA_API_TOKEN` | API token (`tk_...`) or JWT (`eyJ...`) | none |
| `VIKUNJA_ALLOW_AUTH_CHANGES` | `true` allows `vikunja_auth` connect and disconnect when the login comes from the two variables above | `false` |
| `LOG_LEVEL` | `error`, `warn`, `info` or `debug` | `info` (`debug` when `DEBUG=true`) |
| `DEBUG` | `true` turns on debug logging when `LOG_LEVEL` is not set | `false` |
| `VIKUNJA_BULK_WRITE_CONCURRENCY` | Parallel writes in bulk operations | `1` (safe for SQLite) |
| `VIKUNJA_MAX_TASKS_LIMIT` | Most tasks one list may load, up to 50000 | `10000` |

`MCP_MODE` only appears in the startup debug log. `NODE_ENV=test` stops the server
from starting; leave it unset otherwise.

There are no rate limit, request size or timeout settings. See
[Rate limiting](RATE_LIMITING.md).

## Login

With `VIKUNJA_URL` and `VIKUNJA_API_TOKEN` both set, the server logs in at startup.
All clients of the process share that login, so `vikunja_auth` `connect` and
`disconnect` are refused: one client could otherwise switch or drop the account
for all of them. To change the login, change the variables and restart. To let
clients change it, set `VIKUNJA_ALLOW_AUTH_CHANGES=true`.

Without both variables, log in with `vikunja_auth` `connect`. Calling it again with
a different token or URL replaces the login.

The user and export tools are registered at startup, and only when the login at
that point is a JWT.

## For contributors

`src/config/` holds a `ConfigurationManager` that the running server does not use.
It does not read environment variables. Settings are read where they are used:

| Setting | File |
| --- | --- |
| Login | `src/auth/environmentLogin.ts` |
| Logging | `src/utils/logger.ts` |
| Task limit | `src/utils/memory.ts` |
| Bulk concurrency | search for `VIKUNJA_BULK_WRITE_CONCURRENCY` in `src/` |
