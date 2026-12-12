# LateFrame

**How long should a dashboard keep accepting late events?** Replay a slice of your own event log, compare correction periods and find the shortest tested period that meets your coverage target.

[Open LateFrame in your browser](https://sysantonio.github.io/lateframe/) · [Download an example file](https://sysantonio.github.io/lateframe/fixtures/demo.ndjson)

Use the local browser app to map fields and export a CSV, or pipe NDJSON through the Node.js CLI. Both run the same event-time window engine. No packages or accounts required.

## Analyze your own file

Use the [hosted app](https://sysantonio.github.io/lateframe/) or serve the same files locally with Python 3.

```sh
git clone https://github.com/sysantonio/lateframe.git
cd lateframe
python3 -m http.server 8080 --bind 127.0.0.1
```

Open [localhost:8080](http://127.0.0.1:8080/), choose a file and map the event ID, timestamp and optional partition. Keep the original **arrival order**. The app reads the file in the browser, keeps it in memory and exports only aggregate numbers. No analytics or upload endpoint.

```jsonl
{"event_id":"e31","source":1,"ts":"2026-06-01T08:00:16Z"}
{"event_id":"e29","source":1,"ts":"2026-06-01T08:00:03Z"}
```

- Choose seconds, milliseconds or ISO 8601 with a zone. Times are floored to seconds.
- One ID must refer to one timestamp and partition. Use strings for large numeric IDs. The field `type: "tick"` is reserved for source progress without an event.
- The web app accepts up to 2 MiB, 20,000 records, 64 partitions and 32 choices. Use the CLI for larger streams with the standard fields.
- A missing ID means an event absent from the result. Several late retries can refer to the same ID, so counting dropped rows alone can overstate data loss.

## Read the trade-off

On the [sample stream](fixtures/demo.ndjson) with ten-second windows and two seconds of disorder, one extra second recovers the last unique event.

| Correction period | Unique events kept | Missed | Peak retained IDs |
| ---: | ---: | ---: | ---: |
| 0 s | 6 / 9 | 3 | 3 |
| 8 s | 8 / 9 | 1 | 6 |
| **9 s** | **9 / 9** | **0** | **7** |
| 20 s | 9 / 9 | 0 | 9 |

This is a measurement of one trace. A quiet partition can stall the watermark and delay memory release. Test representative peak and quiet periods before selecting a policy. Peak IDs measures how many IDs the engine held for deduplication.

## Automate a replay

Use Node.js 22 or later from the repository root. The CLI expects `id`, `partition` and `time` in whole seconds.

```sh
node bin/compare.mjs --lateness 0,8,9,20 < fixtures/demo.ndjson
node bin/lateframe.mjs --lateness 9 < fixtures/demo.ndjson
node --test
```

The first command compares policies in one pass. The second emits a JSON line per arrival and flushes at EOF. Apply each update as a replacement keyed by window start and version. Summing the revisions would count corrections twice.

[CLI comparison guide](docs/calibration.md) · [Clock rules and PostgreSQL upserts](docs/design.md) · [Analysis API](src/analyze.mjs) · [Tests](test)
