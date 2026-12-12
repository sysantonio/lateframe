# A window can be published before it is final

Consider a live dashboard showing click counts. At 12 seconds, the first
ten-second window shows two clicks. A click stamped 6 seconds arrives next.
A consumer that increments its running total on every message will double
count. LateFrame sends **replacement rows** keyed by window start.

| Arrival in the sample | Watermark | Window [0, 10) | Change |
| --- | ---: | --- | --- |
| 5 | 12 | 2 clicks, v1 | First estimate |
| 6 | 12 | 3 clicks, v2 | Late click |
| 8 | 18 | 3 clicks, v3 | Final, IDs evicted |
| 9 | 18 | Unchanged | Click at 8 s rejected |

## Clock and admission rules

All times are nonnegative safe integer seconds. A window starts at a multiple
of `windowSize` and excludes its end. The engine only creates nonempty windows.
Each partition reports its largest accepted timestamp minus `disorder`,
clamped to zero. The watermark **W** is the minimum of those clocks. It stays
`null` until every configured partition reports progress.

For each click, use the watermark **before** accepting it, in this order.

1. Reject a click as `too-late` when **W ≥ end + lateness**. A retry after
   finalization hits this rule even though the ID has already been freed.
2. A retained ID with the same partition and time is a `duplicate`. A changed
   partition or time is a `conflict`. Both leave all clocks untouched.
3. When **end ≤ W < end + lateness**, accept the click as a `correction`
   and immediately publish the new count. Even an initially empty window can
   get its first row this way.
4. Otherwise, count the click and advance the source clock if appropriate.
   A tick advances a clock without contributing a click.

When **W** crosses the end, issue a provisional row. At **end + lateness**,
issue the final row and release the window and its IDs. A watermark jump
crossing both thresholds emits just one final row. `finish()` explicitly
ends the stream, flushes any remaining windows and rejects subsequent input.
The terminal watermark is encoded as `null` with `finished: true` in snapshots.

## Sink contract

Each upsert carries the full count. For a single run and fixed configuration,
only apply strictly newer versions. For example, a PostgreSQL sink with
primary key `(run_id, window_start)` can apply each update atomically.

```sql
INSERT INTO click_counts (run_id, window_start, count, version, final)
VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (run_id, window_start) DO UPDATE
SET count = EXCLUDED.count, version = EXCLUDED.version, final = EXCLUDED.final
WHERE click_counts.version < EXCLUDED.version;
```

A replay with a different arrival order or configuration needs its own run ID.
The engine is in memory. It has no checkpoint protocol or atomic coupling
between source offsets and sink writes.

## Limits and cost

- A slow or missing partition can stall eviction indefinitely. Send a tick
  only when the source can justify advancing its event clock. An inaccurate
  future tick can cause valid clicks to be dropped.
- IDs are globally unique across partitions and must keep their original
  timestamp. Reusing an evicted ID with a *new* time can count it again.
  Permanent uniqueness requires an external durable index.
- The retained state consists of partition clocks, one heap entry per active
  window and the IDs of all unfinalized clicks. High input rates can exhaust
  memory even with a short correction period.
- Clock advancement scans **P** partitions. Opening or transitioning a
  window costs **O(log W)** for **W** active windows. Finalization also
  visits each released ID once. A batch of **K** updates is sorted by start
  in **O(K log K)**. Snapshots sort all active windows and are for inspection.
- The seeded test compares each prefix of 40 synthetic streams against an
  oracle that retains the entire input history and rescans it independently.
  This catches premature eviction, missing corrections and invalid versions.
