[![diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/Boyoke-Encok/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/Boyoke-Encok/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

# diff-speed-01-run-20261126

A faster drop-in for makefun-diff 1.0.0: for every case's input `{ old, new }` it
returns make.fun's own patch of the two texts, exactly as makefun-diff 1.0.0
does, in less CPU time.

## How it works

- Lines are cut after every `\n` (a `\r` is part of its line) and hashed to small
  integer ids once, up front, so the search compares integers instead of strings.
- The edit script is Myers's greedy search over what is left after the common
  prefix and suffix, with makefun-diff's own tie-break (deletion preferred),
  no edge pruning, and every equal run followed to its end.
- The search keeps the furthest reach per diagonal in flat `Int32Array` rows
  instead of the reference's linked path objects, and the exact script is rebuilt
  afterwards by walking those rows backwards and re-applying the same choices.

## Layout

- `solve.js` — dependency-free ES module exporting `run(input)`.
- `main.ts` — the harness driver: reads `/input/cases.json`, answers each case
  with `run`, writes `/output/answers.json`.
- `LICENSE` — MIT.

## Entry

Competition: [diff-speed-01-run-20261126](https://make.fun/bounty/diff-speed-01-run-20261126)
