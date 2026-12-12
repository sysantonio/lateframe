# How long should a window accept corrections?

Replay the same arrivals through several independent engines in one pass. Keep
the original delivery order, including ticks. Sorting by event time would
erase the delay you are trying to measure.

```sh
node bin/compare.mjs < fixtures/demo.ndjson
```

```text
seconds  kept  corrections  tooLate  duplicates  conflicts  peakIds
      0     6            0        3           1          0        3
      3     8            2        1           1          0        6
      8     8            2        1           1          0        6
      9     9            3        0           1          0        7
     20     9            3        0           1          0        9
```

**One second makes the difference.** At arrival 9 the watermark is 18.
Click `c7` belongs to the window ending at 10. With eight seconds of
lateness that window is already final. With nine seconds it can still change.
On this trace, 20 seconds captures the same nine clicks as nine seconds while
retaining two more IDs at peak.

## Try another trace

```sh
node bin/compare.mjs --partitions A,B --window 10 --disorder 2 --lateness 0,5,10 < fixtures/demo.ndjson
```

- `seconds` is allowed lateness after the window end in event time.
- `kept` includes `corrections`. Add `kept`, `tooLate`, `duplicates` and
  `conflicts` to reconcile click arrivals. Ticks advance clocks separately.
  A retry after finalization is classified as too late, so a drop does
  not necessarily represent a lost unique click.
- `peakIds` measures the largest number of click IDs retained after any
  input. It excludes transient allocations. The tool derives it from kept
  clicks minus finalized counts and checks the totals again at end of input.

Compare representative traces before choosing a delay. Each choice holds
its own live state. A stalled partition can prevent eviction for every
choice. Check [the watermark and ID assumptions](design.md) before interpreting
the results.
