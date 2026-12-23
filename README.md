# circuit-ci

circuit-ci is a test runner and change checker for TapeOut circuits on X Layer. Its MCP server lets AI agents inspect circuits, run checks, and compare snapshots. It uses Node.js built-ins and reads X Layer at `https://rpc.xlayer.tech` (chain ID 196) with `eth_chainId`, `eth_call`, `eth_blockNumber`, and `eth_getStorageAt`.

The local evaluator implements TAP-02 (Draft), including LATCH state ordering, REF state blocks, and LSB-first bit packing. It ports TapeOut's MIT-licensed reference implementation and uses the official vectors in [`spec/vectors.json`](spec/vectors.json). [TAP-02 reference implementation](https://github.com/TapeOutProtocol/TAPs/blob/main/assets/tap-02/reference.py)

**Public circuit index:** https://driedsandwich.github.io/circuit-ci/ · **Demo video:** https://youtu.be/I1YDMMIrV8M · Built for X Layer TapeOut Accelerate

## What it is

circuit-ci checks that circuits taped out on X Layer still compute what they should. TapeOut is a protocol that stores logic circuits as contracts on the X Layer blockchain, where products and other circuits can use them ("tape-out" means publishing a circuit this way). circuit-ci is an MIT-licensed Node.js 22 toolkit with no dependencies, in four forms: a command-line tool, a GitHub Action, an MCP server (the standard way AI agents call tools) and a public index.

- `check` takes the expected outputs of a circuit: a truth table, or a sequence of steps for circuits with LATCH memory. It evaluates every case twice, locally with a port of the TAP-02 reference evaluator and on chain with the circuit's own `eval` or `step`. It lists every mismatch and exits with code 0 (pass), 1 (failure) or 2 (error), so a CI job can stop on failure.
- `snapshot` pins the current block and saves the netlist hash, `circuitInfo`, beacon address, and implementation address for the circuit and every recursive REF target. `drift` pins a fresh block and reports differences from the snapshot.

## Who it is for and how we reach them

Circuit designers; teams that build DeWEB sites, games or agents on TapeOut circuits; ecosystem teams who want to see what is actually on chain; and AI agents. Plan: make each form lead to the others. Every circuit page in the index shows the exact commands to test that circuit and to compare it later with a saved snapshot, and the README shows how to add the GitHub Action and the MCP server.

## How it uses TapeOut on X Layer

Everything is read-only RPC (`eth_call`, plus `eth_blockNumber` and `eth_getStorageAt` to pin a block and find each processor's beacon); circuit-ci never signs or sends a transaction. It reads taped-out netlists and `circuitInfo`, calls TapeOut `eval` and `step`, and follows REF elements (one circuit using another) recursively. Checking for changes matters because, in the words of the TAP-02 specification's security considerations, "processor contracts are beacon proxies and the factory is not sealed, so stored netlists and their evaluation could change after tape-out", and a circuit's meaning depends on the circuits it references.

## How it differs from existing tools

Among the roughly 40 projects on the event's public voting page are circuit tools (an optimizer, natural language to NAND with exhaustive checks before tape-out, collaborative tape-out) and an integrity monitor for TapeOut and DeWEB. circuit-ci complements them by focusing on circuits that are already on chain: it checks their behavior against on-chain `eval` and `step`, compares them with a saved snapshot to find changes after tape-out, including changes in the circuits they reference, reports through CI exit codes and pull-request annotations, gives AI agents the same checks through MCP, and publishes an index of every circuit with a readable record in our scan. The problem it addresses: a product built on taped-out circuits needs a repeatable way to confirm that those circuits, and the circuits they reference, still behave as expected.

## Business model (plan, not yet validated)

The open-source core stays MIT and free. The plan is a hosted layer around the index and monitoring: scheduled drift checks, team alerts and history, and API access for agents and scripts. This is a hypothesis, not validated revenue.

## Why people would pay and keep using it

Hypothesis: teams whose products depend on taped-out circuits will pay for continuous monitoring that follows REF dependencies, while local verification stays free. The TAP-02 specification recommends that verifiers record, for every circuit they read, the block number, the REF closure and the circuit implementation behind the beacon; circuit-ci snapshots now record all three, and a hosted monitor would keep that record over time. If that holds, use would continue for as long as those circuits remain part of a product.

## What we built during the event

Built during X Layer TapeOut Accelerate by one person with AI coding assistance: the CLI, the GitHub Action, the MCP server and the public index. Verified on X Layer: a circuit with REF elements (48 inputs, 24 outputs) matched on-chain `eval` for 64 different input patterns, and a LATCH circuit matched on-chain `step` over an 8-step sequence for both state and outputs. A full read-only scan of X Layer (2026-11-30, 0 request errors) found 12,009 circuits with readable records across 240 processors. The index shows 349 groups of circuits with identical netlist bytes (the largest has 1,545 circuits; identical bytes do not show who designed a circuit first); 44 groups of combinational circuits with up to 6 inputs that have the same inputs, outputs and truth table but different bytes, so designs can be compared by gate count (the full adder has 10 designs, from 9 to 31 gates); and the most referenced circuits (one is referenced by 228 other circuits). Snapshots pin one block and record the REF closure and each processor's beacon and implementation (on X Layer, beacon 0xf70d…991c and implementation 0x977f…29b2, matching the addresses listed in TAP-02).

## What is next

Refresh the index on a schedule and send alerts when a watched circuit or one of its REF dependencies changes. Snapshots now record the pinned block, REF closure, and beacon implementations. [TAP-02 section 7, requirement 3](https://github.com/TapeOutProtocol/TAPs/blob/main/TAPs/TAP-02.md#7-requirements-for-tools-and-verifiers)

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

CLI vectors use binary or hexadecimal integers with signal zero at the least significant bit. A spec may also use a `truth` JavaScript expression to generate expected outputs from the array of input bits `i`. The CLI executes `truth` as JavaScript, so use trusted specs. `--local` substitutes a hex netlist and takes dimensions and direct REF targets from the deployed circuit. `netlist.hex` in the example is your own file, one hex string of TAP-02 records; this repository does not include it, and a missing file exits 2.

```sh
REF_PROCESSOR=0xcc42b53b967f341534f285010f4fff67107b958a
node bin/circuit-ci.js snapshot "$REF_PROCESSOR" 5 --out snapshot.json
node bin/circuit-ci.js drift snapshot.json
```

`snapshot` records the block number as a JSON number in `block`. At that block it reads `circuitInfo`, the raw netlist bytes for `netlistSha256`, the processor's ERC-1967 `beacon` address, and the address returned by the beacon's `implementation()` as `implementation`. The snapshot includes these fields for the circuit and every distinct recursive REF target. A zero beacon slot is recorded as the zero address with `implementation` set to `null`. [TAP-02 section 7, requirement 3](https://github.com/TapeOutProtocol/TAPs/blob/main/TAPs/TAP-02.md#7-requirements-for-tools-and-verifiers)

`drift` pins the latest block, prints the snapshot block and the block it read, and reports changes to recorded fields and REF membership. Legacy snapshots with `"block": "latest"` and no beacon or implementation fields still compare the fields they contain and produce one note that the snapshot predates implementation tracking. `check`, `eval` and `drift` exit 0 on agreement and 1 on a failed comparison. Usage, file and RPC errors exit 2.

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

`snapshot_circuit` returns the same JSON as the CLI snapshot file. `drift_check` includes `snapshotBlock`, `currentBlock`, and the legacy `note` when applicable.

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

A live re-scan on 2026-11-30 (starting at block 77,245,408) read processor indices 0 through 2 again. All 230 records matched the published JSONL byte for byte (the re-scan counted 2 request errors and still wrote all 230 records).

## Tests

```sh
node --test
CIRCUIT_CI_OFFLINE=1 node --test
```

| Run | Tests | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: | ---: |
| Online | 24 | 24 | 0 | 0 |
| Offline | 24 | 16 | 0 | 8 |

The online tests compare deployed circuits to the local evaluator and exercise the CLI, MCP, and snapshot read paths. The offline run skips live X Layer checks. Local verification used Node.js v22.22.3 (2026-11-30). The GitHub workflow uses Node.js 22.

## Limits

- `snapshot` and `drift` pin their reads to one block per run. The public RPC must retain state for that block until the reads finish.
- The offline MCP evaluator accepts a standalone netlist. A REF needs target netlists, which the on-chain tools resolve automatically.
- Netlist evaluation is not resource-bounded. The CLI caps exhaustive `truth` checks at 20 input bits.
