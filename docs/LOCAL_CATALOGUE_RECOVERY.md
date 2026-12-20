# Recovering a catalogue database and original photos together

Run the isolated rehearsal from the repository root with the same Node installation used for the v2 tests.

```sh
node --test v2/tests/recovery-drill.test.mjs
```

The command creates a synthetic seller in a fresh private temporary directory. It accepts no workspace path, runs the real HTTP handlers and filesystem adapters in process, makes no outbound requests and removes its temporary files. The source, backup and restore target are different directories. A passing run exercises the following sequence.

1. Create a shop with two distinct original photos. Publish a dress with the first photo. Privately change its title and cover to the second. Start a synthetic import, acknowledge one source and interrupt the job.
2. Stop the writer and close the database. Use SQLite’s `VACUUM INTO` to take a self-contained database snapshot. Record its SHA-256 digest separately and copy the complete objects directory while writers remain stopped. This keeps the database and originals at the same recovery point.
3. Disconnect the source directory. Reserve a fresh destination and copy the backup into staging. Check the copied database digest, SQLite integrity and foreign keys. For every asset, check its shop-specific object key, exact byte length and SHA-256 digest against the database. Promote the verified copy into the destination before starting the local runtime. Starting an empty runtime first can silently create a new database.
4. Sign in again as the synthetic seller and compare the saved readiness, preview, history, source and job responses. The anonymous product still has the published title and original cover. The owner can read the changed title and private photo. Anonymous requests for that private photo and the draft are denied.
5. Resume the interrupted import. The same job acquires a fresh lease, rejects the previous lease and completes with the previously acknowledged source. The publication is unchanged.
6. Repeat against a backup missing one photo and one with a same-length corrupted photo. Each fails before exposing a restored catalogue, identifies the exact asset ID and object key, and leaves the destination empty. Recover the matching original from a separate good copy and restart in a fresh destination. A previously populated destination is refused.

The drill re-creates a local worker secret when the restored runtime starts. A deployed worker needs the matching credential provisioned separately through its secret store. Database snapshots contain private catalogue and authentication records. The test uses only generated data and keeps original bytes and secrets out of Git.

## What still needs a hosted rehearsal

The local result establishes a recovery method for a stopped SQLite/filesystem workspace. The hosted site uses managed D1 and R2 bindings. Before relying on hosted recovery, identify who can obtain a consistent database recovery point and matching originals, verify their actual retention, and rehearse restoring both into isolated bindings. Check media hashes, publication privacy and paused work before any cutover. Confirm how existing sessions and worker credentials should be rotated and measure elapsed time on representative data.

On 20 December 2026 the local crawler retrieved both official reference pages successfully. D1 documents point-in-time recovery within a plan-dependent retention window. The database recovery point covers database records. R2 documents bucket lock rules that can protect matching objects against deletion or replacement for a retention period. The project’s actual plan, settings, backup copies, restore permissions and recovery time have not been verified. [D1 Time Travel and backups](https://developers.cloudflare.com/d1/reference/time-travel/) · [R2 bucket locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/)
