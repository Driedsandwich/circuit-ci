# circuit-ci

circuit-ci is a test runner and change watcher for TapeOut circuits on X Layer. Its MCP server lets AI agents inspect circuits, run checks, and compare snapshots. It uses Node.js built-ins and reads X Layer at `https://rpc.xlayer.tech` (chain ID 196) with `eth_chainId` and `eth_call`. The index scanner also uses `eth_blockNumber` to pin its reads.

The local evaluator implements TAP-02 (Draft), including LATCH state ordering, REF state blocks, and LSB-first bit packing. It ports TapeOut's MIT-licensed reference implementation and uses the official vectors in [`spec/vectors.json`](spec/vectors.json). [TAP-02 reference implementation](https://github.com/TapeOutProtocol/TAPs/blob/main/assets/tap-02/reference.py)

**Public circuit index:** https://driedsandwich.github.io/circuit-ci/ · **Demo video:** https://youtu.be/H7Z5lcFF9WI · Built for X Layer TapeOut Accelerate

## What it is

circuit-ci is read-only CI and observability for TapeOut circuits on X Layer: test on-chain behavior, detect changes after tape-out, and inspect dependencies. It is an MIT-licensed, dependency-free Node.js 22 toolkit with a CLI, a GitHub Action, an MCP server and a public index. `check` compares an expected truth table or LATCH step sequence against both a local port of the TAP-02 reference evaluator and on-chain `eval` or `step`, and reports every mismatch with CI exit codes. `snapshot` and `drift` fingerprint the netlist bytes, `circuitInfo` and every REF dependency, recursively.

## Who it is for and how we reach them

Circuit designers; teams building DeWEB apps, games or agents on TapeOut circuits; ecosystem teams who want to see what is actually on chain; and AI agents. Plan: make the open-source CLI, the GitHub Action, the MCP tools and the public index point to each other. Every circuit page in the index shows the exact commands to test and watch that circuit.

## How it uses TapeOut on X Layer

Everything is read-only `eth_call`; it never signs or sends a transaction. circuit-ci reads taped-out netlists and `circuitInfo`, calls TapeOut `eval` and `step`, and follows REF targets recursively. Watching for change matters because the TAP-02 specification notes that processor contracts are beacon proxies and the factory is not sealed, so stored netlists and their evaluation could change after tape-out, and REF circuits depend on other circuits.

## How it differs from existing tools

Among the projects on the event's public voting page are circuit tools (an optimizer, natural language to NAND with exhaustive pre-tape-out checks, collaborative tape-out) and an integrity monitor for TapeOut and DeWEB. circuit-ci focuses on what is already on chain: live read-only checks against on-chain `eval` and `step`, change watching after tape-out that follows REF dependencies, CI exit codes and pull-request annotations, MCP tools for agents, and a public index of every readable circuit. The problem it addresses: products built on taped-out circuits need a repeatable way to confirm that those circuits, and the circuits they reference, still behave as expected.

## Business model (plan, not yet validated)

The open-source core stays MIT and free. The plan is a hosted layer around the index and monitoring: recurring drift checks, team alerts and history, and convenient API or agent access. This is a hypothesis, not validated revenue.

## Why people would pay and keep using it

Hypothesis: teams whose products depend on live circuits will pay for continuous, dependency-aware monitoring while local verification stays free. Use continues as long as those circuits and their REF dependencies remain part of a product and need re-checking.

## What we built during the event

Built by one person with AI coding assistance: the CLI, the GitHub Action, the MCP server and the public index. On X Layer, a REF circuit with 48 inputs and 24 outputs matched on-chain `eval` for 64 inputs, and a LATCH circuit matched on-chain `step` over an 8-step sequence for both state and outputs. A full read-only scan finished with 0 request errors: 12,009 readable circuits across 240 processors. The index lists 349 groups of circuits with identical netlist bytes (the largest has 1,545 circuits), 44 groups with the same function but different bytes, and the most referenced circuits; one circuit is referenced by 228 other circuits.

## What is next

Refresh the index on a schedule, add alerts for watched circuits, and harden the CI, MCP and drift workflow around live TapeOut data.

## CLI

Clone the repository and run these commands from its root with Node.js 22 or newer. There is no install step.

```sh
PROCESSOR=0x3219771f4934e4b93e06f971fb491b3b472ef089
node bin/circuit-ci.js info "$PROCESSOR" 1 --json
node bin/circuit-ci.js check "$PROCESSOR" 1 --spec examples/xlayer-3219-pass.json
```

`info --json` emits one object with circuit dimensions, gate and element counts, byte length, SHA-256 and direct REF targets. Omit `--json` for indented output.

Use `eval` for a single comparison. Stateful circuits call `step` with zero initial state unless `--state` is supplied. The JSON result contains `onchain`, `local` and `match`. For stateful circuits it also contains `newState.onchain` and `newState.local`, and `match` includes the state comparison.

```sh
LATCH_PROCESSOR=0x80bf3aa74171b3711b5946d9f39b84f464b4cc0b
node bin/circuit-ci.js eval "$LATCH_PROCESSOR" 1 --input 0b101010 --state 0b1 --json
```

For `check`, each explicit `cases` row supplies an `in` and `out` vector and starts at zero state. Use `sequence` to feed each evaluator's next state into its next step. The sequence begins at zero and checks the expected outputs and agreement on next state. Save this example as `sequence.json`.

```json
{
  "sequence": [
    {"in":"0b000000","out":"0b1010"},
    {"in":"0b111111","out":"0b0000"},
    {"in":"0b010101","out":"0b1000"},
    {"in":"0b101010","out":"0b1000"},
    {"in":"0b111111","out":"0b0000"}
  ]
}
```

```sh
node bin/circuit-ci.js check "$LATCH_PROCESSOR" 1 --spec sequence.json
node bin/circuit-ci.js check "$LATCH_PROCESSOR" 1 --spec sequence.json --local netlist.hex
```

CLI vectors use binary or hexadecimal integers with signal zero at the least significant bit. A spec may also use a `truth` JavaScript expression to generate expected outputs from the array of input bits `i`. The CLI executes `truth` as JavaScript, so use trusted specs. `--local` substitutes a hex netlist and takes dimensions and direct REF targets from the deployed circuit.

```sh
REF_PROCESSOR=0xcc42b53b967f341534f285010f4fff67107b958a
node bin/circuit-ci.js snapshot "$REF_PROCESSOR" 5 --out snapshot.json
node bin/circuit-ci.js drift snapshot.json
```

Snapshots contain the top-level `circuitInfo` tuple and SHA-256 of the raw netlist bytes, plus those values for every distinct REF target reached recursively. `drift` reports changed fields and added or removed targets. `check`, `eval` and `drift` exit 0 on agreement and 1 on a failed comparison. Usage, file and RPC errors exit 2.

## GitHub Action

The composite action runs `check` with `processor`, `id` and `spec`, then runs `drift` when given a `snapshot` path. The caller sets up Node.js 22 and supplies paths relative to its own checkout. Copy the example workflow to the caller's workflows directory; it uses `Driedsandwich/circuit-ci@main` (pin a commit SHA for production use). In GitHub Actions, failing cases and drift are also reported as error annotations on the run and the pull request. This repository runs the action on itself in [`circuit-check.yml`](.github/workflows/circuit-check.yml). [Example workflow](examples/workflow-example.yml)

## MCP

Point a stdio MCP client at the server with the absolute path to your checkout. The server uses newline-delimited JSON-RPC and MCP protocol version `2025-06-18`. [MCP stdio transport](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)

```json
{
  "mcpServers": {
    "circuit-ci": {
      "command": "node",
      "args": ["/path/to/circuit-ci/bin/circuit-ci-mcp.js"]
    }
  }
}
```

| Tool | Arguments |
| --- | --- |
| `circuit_info` | `processor`, `id` |
| `check_circuit` | `processor`, `id`, and `cases` or `sequence` |
| `evaluate_netlist` | `netlist`, `nIn`, `nOut`, `inputs`, optional `state` |
| `snapshot_circuit` | `processor`, `id` |
| `drift_check` | `snapshot` object from a snapshot call or file |

Each tool returns JSON in the text content of the MCP result. `evaluate_netlist` runs offline and returns `outputs` and `newState` as `0x`-prefixed byte strings. Signal zero is the low bit of the first byte. Missing bytes read as zero and extra padding is ignored, as in the TAP-02 vectors.

## Public circuit index

The GitHub Pages source is [`docs/`](docs/index.html). Search by processor address or circuit ID, compare designs by gate count, and follow direct REF relationships. Each indexed record has a shareable detail link with commands to test it and monitor drift. The machine-readable manifest describes the public feeds. [Data manifest](docs/index.json)

Rebuild the index and regenerate the Pages feeds from the supplied scan without using the RPC.

```sh
node scripts/analyze.mjs --publish
```

To collect a new scan, run the scanner from the repository root. Use a separate output directory to keep the supplied scan available.

```sh
node scripts/scan.mjs --out-dir data/new-scan
```

For a limited scan, pass `--start` and an exclusive `--end`. The scanner saves progress in the output directory. Rerun the same command to resume at the recorded block. Run one scanner per output directory. Its JSONL records and metadata can be analyzed with `node scripts/analyze.mjs --data-dir data/new-scan`.

## Observed results

The supplied X Layer scan finished at **2026-11-29 18:06:21 UTC** (2026-11-30 03:06:21 JST). The metadata reports zero request errors and has no scan block number. The factory reported 461 processors at scan start; 240 of them have readable circuit records. [Scan metadata](data/scan_meta.json)

| Measure | Count |
| --- | ---: |
| Circuit records | 12,009 |
| Processors with circuit records | 240 |
| Distinct netlists | 2,201 |
| Truth tables | 5,823 |
| Stateful circuits | 3,068 |
| Circuits with direct REF instructions | 317 |
| Identical-byte groups | 349 |
| Identical-byte groups of standard small gates | 29 |
| Same-function groups with different bytes | 44 |
| Referenced circuits | 72 |
| Distinct direct REF edges | 369 |

Registration order (processor index, then circuit ID) is a proxy for “earlier” and does not prove authorship. Small standard gates are expected to repeat. The REF ranking counts distinct circuits that refer directly to each target. [Index summary](data/summary.json) · [Groups and REF graph](data/clusters.json)

A live check at block 77,206,789 scanned processor indices 0 through 2. All 230 records matched the supplied JSONL byte for byte, with zero request errors.

## Tests

```sh
node --test
CIRCUIT_CI_OFFLINE=1 node --test
```

| Run | Tests | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: | ---: |
| Online | 19 | 19 | 0 | 0 |
| Offline | 19 | 12 | 0 | 7 |

The online tests compare deployed circuits to the local evaluator and exercise the CLI and MCP read paths. The offline run skips live X Layer checks. Local verification used Node.js v26.13.0. The GitHub workflow uses Node.js 22.

## Limits

- RPC comparisons and snapshots use `latest`. A public RPC outage can interrupt a run. Snapshots track netlist bytes and circuit metadata, so proxy implementation changes with identical recorded values are outside their scope.
- The offline MCP evaluator accepts a standalone netlist. A REF needs target netlists, which the on-chain tools resolve automatically.
- Netlist evaluation is not resource-bounded. The CLI caps exhaustive `truth` checks at 20 input bits.
