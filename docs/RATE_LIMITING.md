# Rate limiting

This server does not limit requests. Limit them in Vikunja, or in the proxy in
front of it.

Earlier versions had a limiter with settings such as `RATE_LIMIT_PER_MINUTE`,
`MAX_REQUEST_SIZE` and `TOOL_TIMEOUT`. It only covered `vikunja_auth`, its counts
did not expire as documented, and it counted per process, so clients sharing one
server would have shared one limit. It was removed. Those variables, including the
`EXPENSIVE_`, `BULK_` and `EXPORT_` ones and `RATE_LIMIT_ENABLED`, have no effect
and can be deleted from your configuration.

## What still protects Vikunja

- Bulk writes run one at a time unless `VIKUNJA_BULK_WRITE_CONCURRENCY` is raised.
- One list loads at most `VIKUNJA_MAX_TASKS_LIMIT` tasks, and `allTasks` stops after
  100 pages and says so.
- Failed calls are retried a limited number of times with growing delays, and
  repeated outages open a circuit breaker.

## If Vikunja limits you

Vikunja has its own limiter, set with `VIKUNJA_RATELIMIT_ENABLED` and the related
`VIKUNJA_RATELIMIT_*` settings on the Vikunja server. It answers with HTTP 429.
Ask for fewer or smaller operations, or raise the limit there.
