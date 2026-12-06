# Backup and recovery

Keep database archives, environment files and signing material in protected
storage outside the repository. Back up PostgreSQL and MongoDB together and
record the application tag, capture time and Compose configuration. PostgreSQL
stores users, monitors, incidents, outbox intents and migration history. MongoDB
stores check observations. Redis stores active schedules and BullMQ state.

Use `pg_dump -Fc` for a PostgreSQL archive and `mongodump --archive` for MongoDB.
Run the tools against an approved instance with credentials supplied through
its normal environment or secure client configuration. Verify that a scheduled
backup actually produced a readable file. Keep the associated deployment
environment, JWT and TLS configuration in a separately protected backup.

Restore into empty, isolated databases first. For PostgreSQL, create a new
database, then use `pg_restore -d <isolated-database> <archive>`. For MongoDB,
use `mongorestore --archive=<archive> --nsFrom='<source>.*' --nsTo='<isolated>.*'`.
Verify representative records and `schema_migrations` before pointing an
isolated API or worker at the restored databases. Never direct these commands
at the active application database.

Redis uses append-only persistence in Compose. Preserve the Redis volume and
test its recovery separately. Reconcile monitor scheduling after a restored
worker starts. PostgreSQL can replay pending outbox rows and reclaim expired
claims. An intent marked dispatched may need operator investigation if the
corresponding Redis state is lost. The application does not guarantee
exactly-once delivery, including an SMTP acknowledgement lost after sending.

In the Phase 5 isolated Compose project, synthetic PostgreSQL dump and restore
verified a record in 702 ms, MongoDB archive and namespace restore verified a
record in 1,412 ms, and a Redis marker survived restart in 1,285 ms. These
measurements describe small fixtures. They do not establish recovery time
against production-sized datasets or coordinated point-in-time recovery.
