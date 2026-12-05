# Backend runtime operations

Use this procedure for the coordinated release containing the independent
Worker. The [Technical Design](../technical-designs/TD-WORKER-001.md) owns
processing guarantees, privilege scope and initial budgets.

## Preparation and runtime configuration

Pin the API, Worker and Web images to the same source candidate. Reuse the
API image for its one-shot `dist/scripts/migrate-up.mjs` preparation command.
Serialize preparation and operator migration commands for the same database.
Use the existing database owner for an existing volume and keep the volume
in place.

The preparation environment contains database host, port and name, the
preparation login, and the two runtime logins to provision. The API receives
only its own database credentials plus Redis, direct IAM mail, Web, MFA and
any enabled OAuth/MCP settings. The Worker receives only its own database
credentials and enabled provider settings. Supply secret values through the
deployment environment and keep them out of terminal transcripts and logs.
Runtime passwords must pass SASLprep and be distinct after normalization.
Preparation sends salted SCRAM-SHA-256 verifiers to PostgreSQL. Protect any
database logs that capture preparation statements as credential material.

Implementation uses an API pool of up to ten connections, a Worker pool of up
to four connections per replica and a preparation pool of one. Preparation
checks the runtime logins sequentially after closing its owner pool. Include
reserved and operator connections in the deployment database capacity.
Validate timing and capacity with representative data before increasing the
replica count.

## Cutover

1. Record the current image identities, migration inventory, published
   policy revision identifier and aggregate queue counts, including active
   and expired claims. Record the enabled channels and provider secret
   references without writing values, destinations or payloads.
2. Compare the old API's effective email, Slack and SMS configuration with the
   Worker service specification. The new `WORKER_NOTIFICATION_CHANNELS`
   inventory must include email and exactly the optional channels intended
   for the release. All replicas must use the same service specification and
   provider credential versions. Check this in the deployment configuration.
3. Stop every old API consumer process and observe quiescence. Leave the
   database volume and claim state intact. Hold external deployment
   automation until the coordinated transition is complete.
4. Run preparation, then review the one-shot exit result. It checks both
   runtime logins using real connections after migration, IAM bootstrap and
   grants. Resolve any error at its reported prerequisite before admitting
   application traffic.
5. Start the new Worker, confirm its startup and observe recovery and actual
   durable settlement. Start the API and check direct IAM mail, inbox access,
   manual Audit purge and continued event production. Check configured
   OAuth/MCP entry points before restoring traffic.

For the local Compose profile, after confirming the old services have
stopped, these commands stage the transition:

```bash
docker compose build api worker web
docker compose up -d --wait postgres redis mailpit
docker compose up --force-recreate --no-deps --exit-code-from migrate migrate
docker compose up -d --no-deps worker
docker compose up -d --no-deps api web
```

Run the commands under the same Compose project and release configuration.
Check the published application endpoints before handing traffic over to the
new processes.

## Progress and incident recovery

Inspect the Worker process and its structured `worker.heartbeat` and
`worker.progress` events. Use `docker compose ps worker` and
`docker compose logs --since 5m worker` for the local Compose profile.
Compare actual publication, send and withholding counts with due work,
expired claims and oldest outstanding ages. A polled iteration may finish
after recording a retry. Count `worker.attempt_failed` per loop across Worker
replicas. Each event represents a failed attempt accepted at fenced
finalization, including an exhausted attempt. The `awaitingRetry` gauge counts
rows in retry backoff or due for retry. `recordedAttempts` sums attempts on
retained rows, including successful attempts. Observe unresolved eligibility
checks, expired claims and any increase in dead letters separately.

Run the following check from the active Compose project under local
supervision. It exits unsuccessfully if the Worker service is absent, any
replica is stopped, or any running replica has emitted no heartbeat in its
current run in the last 90 seconds.

```bash
(
  set -e -o pipefail
  ids=$(docker compose ps -aq worker)
  test -n "$ids"
  for id in $ids; do
    state=$(docker inspect --format '{{.State.Running}} {{.State.StartedAt}}' "$id")
    read -r running started <<< "$state"
    test "$running" = true
    docker logs --since 90s --timestamps "$id" 2>&1 |
      awk -v started="$started" '
        $1 >= started && $2 ~ /^\{"event":"worker\.heartbeat"/ { found = 1 }
        END { exit !found }
      '
  done
)
```

Alert on a missing heartbeat for 90 seconds, no completed processing
iteration for five minutes while due work exists, actionable or repeatedly
retried work older than five minutes without resolution, or no successful
Audit purge for two hours. Check provider or database errors using the
release configuration and minimised diagnostics. Redis availability is an
API concern and does not determine Worker progress.

Stop via the process supervisor so the Worker can stop accepting claims and
settle active work. The Worker has 60 seconds for drain and cleanup and the
Compose container grants 75 seconds before forced termination. A provider
handoff interrupted by termination can have an unknown outcome. Allow
lease recovery and its existing attempt budget to govern subsequent work.

## Rollback decision

Stop the new Worker and the new API before restoring the prior complete
release. Check that the existing migration inventory, grants, stored events,
claims, attempts and notification selections are compatible with the
rollback candidate. Restore the prior service configuration and any
authorised prior grants from the retained release record. Confirm the prior
consumer owns the queue before restoring traffic.

If compatibility cannot be established, keep consumers stopped and prepare
a forward fix. Keep newly accepted facts and provider outcomes in the live
database. A stale snapshot, schema reset, parallel old and new consumers, or
manual resend of an uncertain delivery would violate that recovery boundary.
Record the old and new candidate identities, relevant aggregate counts,
verification commands and observed results during rehearsal.
