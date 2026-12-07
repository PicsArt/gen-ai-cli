# `02-commands/meta/`

Meta-commands — they orchestrate other commands rather than running a model directly.

| Command | Wraps | What it does |
|---|---|---|
| `redo` | `gen-ai generate` | Re-runs the last entry from `02-services/history.ts` with optional per-flag overrides (`--prompt`, `--model`, `--ar`, `--duration`, etc.). |

`extend` used to live here as a VEO-only `--times N` chain wrapper; it is now a plain operation (`operations/extend.ts` → `FLOWS.extend`) that reaches every catalog extend model.

## Why a separate folder

`02-commands/operations/` is reserved for the one-liner files that just do `createOperationCommand(FLOWS['<id>'])`. Those are pure operations: one user invocation → one model call → one result.

Meta-commands break that contract:

- `redo` produces zero or one — depending on whether history is empty.

Putting them in `operations/` would lie about that shape. Putting them under `meta/` makes the chain-wrapper category visible in the source tree.

## Status

Bespoke implementations today. If a future pattern emerges (e.g. multi-step pipelines with a shared declarative spec), the factory in `01-command-builder/` could grow to support it. Until then, each file in `meta/` is hand-written.
