> For an independent installation, start with the [root README](../../README.md).
> This document describes the legacy Lakeside studio deployment.

# lakeside-operator (Keir)

**[Latest release](https://github.com/lakesidegamedev/lakeside-ops/releases/latest)** · [All releases](https://github.com/lakesidegamedev/lakeside-ops/releases) · [Changelog](CHANGELOG.md)

Keir is the standing AI operator for A House Divided: the Discord support desk,
the `/summon` edge, the owner DM inbox, and since 4.0 the shared Lakeside agent
harness that routes subagents for any Lakeside work. This component now lives in the public `lakesidegamedev/lakeside-ops` monorepo.
Anything that touches the public game repository (`lakesidegamedev/AHDGame`) goes
through pull requests Keir opens there.

## Slim Keir model settings

Set the route in the service environment. Remove old model and effort overrides
to use the selected route's defaults.

| `KEIR_SLIM_PROVIDER` | Default model | Default effort |
|---|---|---|
| `codex` | `gpt-6.2-sol` | `low` |
| `agy` | `gemini-4-neon` | `medium` |
| `opencode` | `opencode-go/deepseek-v4.1-flash` | Model default |

`KEIR_SLIM_MODEL` and `KEIR_SLIM_EFFORT` override the defaults. The service
account needs the provider CLI, Bubblewrap for external providers, and a
working provider credential. Antigravity uses the CLI account's OAuth token.
OpenCode Go reads `OPENCODE_GO_API_KEY` or the OpenCode Go entry in the service
account's OpenCode auth file. The studio provider runner needs the
`opencode-keir` entry point to apply host admission limits.

After a provider change, the new session starts from the saved ticket state
and can read its conversation in the ticket. Each provider's previous session
ID is saved for switching back. External providers use the same Keir tools
for support actions and a network-isolated command tool for ticket checkouts.

## Discord production ramp changes

`KEIR_SLIM_TRUSTED_OPERATIONS_IDS` accepts comma-separated Discord account IDs
for trusted release and economy operators. The configured owners are also
authorized. These operators can confirm demand-ramp activation and set its
maximum rise, maximum lead, or glide share in the configured development
channel. For example, mention Keir and send
`set production gameConfig: {"producerDemandScaleRampMaxRise": 0.1}`.
Keir uses the configured heal-ops writer to dry-run and audit the change, then
reads the live setting back. Stage 2 must be active and unpaused.

Trusted operators can also name the production contract switch and direction in
a development chat. The three switches are government contracts, extraction
issuance, and defence procurement. Keir reads back the result. A generic
disable request asks which switch to change.

Set `KEIR_SLIM_FULL_OPERATOR_IDS` to grant named Discord accounts the full
operator command set, including project intake in development chats, live
operations and moderation commands in the development bot channel. Full
operators can also answer approval cards in that channel. Owner identity and
the private approval inbox are configured separately.

For self-merge requests, map each full operator’s Discord account ID to its
GitHub numeric user ID in `KEIR_SLIM_GITHUB_AUTHORS` as comma-separated
`discord_id:github_id` pairs. In a development channel, an explicit
`@Keir merge PR #1234` requests a squash merge of the requester’s PR, or another author’s PR for a verified repository admin, into
development. Keir waits for required checks on the requested revision and
reports the merge commit returned by GitHub.

## FOMC channel access

Set `KEIR_SLIM_FOMC_ACCESS_CHANNEL` to the private `central-banks` channel and
`KEIR_SLIM_FOMC_ACCESS_ROLE` to the `FOMC Member` role. Give that role no
server-wide permissions and grant it View Channel in `central-banks`.
Keir checks the live US committee and linked Discord accounts every five
minutes. It adds the role to seated players in the server and removes it when
they leave the committee. The sync holds changes during an active turn or when
the roster or role scope cannot be verified.

## What runs

| Unit | Entry | Role |
|---|---|---|
| `keir-operator` | `operator.js` | Durable owner operator and support desk: tickets, owner commands, decisions, publishing, releases |
| `keir-summon` | `server.js` | Discord `/summon` edge, forwards pokes to the operator |
| `keir-inbox` | `inbox.js` | Owner DM inbox and reward claims (ops dashboard `/inbox`) |
| `lakeside-agent` CLI | `rust/bins/lakeside` | Raw task harness; root `lakeside` is the product setup/client CLI |

The live Keir hub is an ops dashboard page, `/keir` (LSGD-ops-dash `keir-hub-*.js`), reading this operator's ledger, usage log, and harness database.

All units run from a pinned release under `/opt/keir/current` (Node) and
`/opt/keir/bin` (Rust). Merging to `main` changes nothing live until a release is cut.

## Architecture (4.0)

- **Node operator** (`operator.js`, `lib/operator/*`): owns job, ticket and effect
  state (`ledger.json`), the tool broker and its policy, receipts, the publisher,
  the status card, decisions, admission lanes. Models never get authority from
  text; every external effect needs a receipt.
- **Rust harness** (`rust/`): `harness-core` (blast radius classes, status truth,
  task graph, routing with provider capabilities and data classes, outcome labels,
  metrics), `harness-store` (ledger and event-sink readers, `harness.db`, MCP
  client), `harness-runner` (per-attempt loopback MCP endpoint, tool backends,
  subscription CLI invocations, traces, admission), `lakeside`.
- **Runner split**: subscriptions only, so each provider CLI (Claude, Codex, Muse,
  Antigravity) owns its model loop with built-in tools off; the harness serves the
  tools over a loopback MCP endpoint and keeps the trace. `KEIR_RUST_RUNNER_LANES`
  decides which operator lanes execute through `lakeside activation`.
- **Gates in code, not in the brief**: blast radius hold for economy promotions,
  status words bound to receipts, player register filter, ticket post shape,
  blocked-on-owner silence, monologue cap, Jev intake tagging and post screening.

`KEIR.md` is the model brief. `docs/OPERATOR.md` is the operator design note.
Runbooks, plans and incident notes live in ops-knowledge, never here.

## Layout

```
operator.js  server.js  inbox.js   entry points
lib/operator/                     broker, agent, providers, publisher, gates, decisions, store
lib/inbox/                        inbox ingestion and discovery
test/                             node:test suites (KEIR_JEV=off, no network)
rust/                             Cargo workspace: crates/{harness-core,harness-store,harness-runner}, bins/lakeside, deploy/
deploy/                           release.sh, install.sh, systemd units and env examples
bin/                              operator scripts (handoff, scores, lessons)
assets/                           chart fonts and marks
```

## Develop

```
npm test                                  # Node suites, Jev off, no network
cd rust && cargo test                     # Rust suites
```

Work in a registered worktree under `worktrees/`, never on the main checkout.
Conventional commits. Feature PRs add lines under `## Unreleased` in
`CHANGELOG.md`. At release time, `bin/keir-cut.js` moves those lines under a
version heading and updates the Node and Rust manifests together.

## Release

```
deploy/release.sh origin/main --stage     # build and test apps/agent only; leave current unchanged
deploy/release.sh origin/main             # enforce train gate, tag keir-vX.Y.Z, publish, repoint current
systemctl restart keir-operator           # (and keir-summon / keir-inbox when their code changed)
rust/deploy/build.sh                      # build and pin the Rust binaries, install the CLI
deploy/release.sh --rollback              # point current back at the previous release
```

New monorepo versions use `keir-vX.Y.Z` tags and GitHub releases whose notes are their
`CHANGELOG.md` section (`bin/release-notes.js`). Name the version in
`package.json`, `rust/Cargo.toml` and the changelog heading before releasing;
`release.sh` refuses a mismatch.
Each immutable release includes `SOURCE.json` with its canonical repository,
commit and component. Run heavy build/test commands through the shared check
scheduler on the production host.

Owner rulings: the 4.0 build shipped at build pace; from the cutover on, a weekly
release train, nothing ships the day it is written, one shadow day per release.

## Configuration

`/etc/keir-operator.env` (see `deploy/keir-operator.env.example`). The ones that
change behaviour most: `KEIR_WORKER_PROVIDER`, `KEIR_QUICK_PROVIDER`,
`KEIR_CODING_PROVIDER`, `KEIR_RUST_RUNNER_LANES`, `KEIR_RUST_RUNNER_TICKETS`,
`KEIR_JEV`. Secrets are never committed.

Cursor CLI activations can use `cursor:auto`. Each activation links the host's
Cursor CLI login into a private temporary home, exposes only that task's Keir
broker MCP tools, and denies local shell, file and web tools. Cursor login is
host-managed (`cursor-agent login`); do not put Cursor credentials in this file.

## Concurrency and usage

Keir has three dedicated coding slots and three investigation slots. Two chat
slots, an owner slot, Watchkeeper and engineering have separate capacity.
Investigations do not borrow coding slots. Work-record locks, staff claims,
approvals and owner holds still apply. The Rust runner shares eight background
host slots with other external workers and reserves one additional host slot
for conversation. Memory admission still applies. A busy host waits and retries;
a reserved slot cannot guarantee provider availability or response latency.

The independent Watchkeeper systemd unit allows half a CPU for its short runs.
Cold Node HTTP-client startup needs headroom within the fixed five-second read
deadline. The unit still has a 128 MiB memory cap and a 45-second start timeout;
the observer's request and run deadlines and read-only scope are unchanged.

Periodic notebook freshness scans yield between notes so local Git checks do
not monopolize the event loop. The operator can serve HTTP and heartbeat
callbacks while the scan continues, with the same source and evidence checks.

`node bin/keir-usage.js [usage.jsonl] [hours]` reports measured tokens and
approximate API-equivalent USD by provider/model and task. The authenticated
admin endpoint `GET /v5/usage` reports the last 24 hours plus live lane occupancy
and queue counts. It requires the operator admin bearer token. Neither surface
includes prompts or secrets.

API-equivalent estimates use a dated exact-model rate table with source URLs.
They are scenarios for standard text-token API pricing, not subscription bills.
Cache counts are normalized by provider; missing usage and unknown models remain
explicitly unpriced. The upper scenario allows OpenAI long-context premiums and
unknown Claude cache TTL. It excludes service-tier/regional premiums, tools,
audio and cache storage. Update and verify the rate table when prices change.
Old Rust Claude records omitted cache creation and are left unpriced; new
records retain it. Muse currently supplies no normalized token usage.

Task finishes are recorded separately from activations and child finishes.
They are not evidence of a deployed feature or a resolved support ticket.
Concurrency is capacity; compare equal time windows and delivered outcomes
before claiming a throughput improvement.

## Work queue and wait reviews

Activity uses the authenticated app `/work` projection. Studio support tickets
come from an open-only source with freshness and completeness indicators. All
live owner tasks remain in `/tasks`, independently of the recent-history limit.
Parent/child state, ownership, decisions and uncertain outcomes have distinct
labels. A finished task cannot close an open ticket by implication.

A checkpoint may supply `completionMinutes` plus `estimateBasis` for a credible
whole-task forecast. It is labelled as a worker estimate and cannot extend a
deadline or reset wait age. Unknown delivery times remain unknown. Scheduled
checks, task deadlines and delivery estimates are separate fields.

Wait reviews persist their age across timer wakes and text-only checkpoints.
After one hour without material progress, or five minutes after an estimate
expires, a safe waiting task receives one diagnostic wake per progress change.
Claims, uncertain effects and real owner decisions remain held. The queue shows
overdue reviews; recovery is not a claim of successful external delivery.

## Private app attachments

The authenticated owner app accepts up to six images, PDFs or UTF-8 text files
per message, at most 10 MB per file and 20 MB total. Images become metadata-free
JPEGs bounded to 2048 pixels. Upload bytes live in the private state directory,
never the repository. Descriptors bind the saved digest, owner, conversation and
source message. Only the owning task and its delegated children can inspect them
through `view_attachment`; file text cannot approve actions or alter policy.

PDF inspection requires Poppler (`pdftotext` and `pdftoppm`) and `prlimit` on the
agent host. Install `poppler-utils` on Debian/Ubuntu. PDF extraction renders one
selected page, bounded to pages 1-40, a 12 second timeout and 512 MB address space.
Text tool results are capped at 40 KB. Missing PDF utilities return an explicit
inspection error; image and text uploads continue to work.

Pending uploads expire after 24 hours; inactive sent files expire after seven
days. Cleanup runs on new uploads and preserves evidence for active jobs and
children. The private upload store is capped at 512 MB. Attachment endpoints
require the same owner session as chat and return `Cache-Control: no-store`.

Independent portal installations supply up to six recent task attachments to the
configured worker as bounded untrusted evidence. Images use private temporary
model inputs that are deleted after the attempt. Standalone mode supplies only
the first PDF page and explicitly labels that limit; the full operator can
request individual pages through the source attachment tool. Uploaded data is
classified as private operations data for native provider privacy checks.

## Common model execution boundary

Operator activations, text helpers and private reflection enter the headless
Lakeside Code runtime through `lib/operator/cli-runner.js`. Provider adapters
live in `apps/cli/headless`; old operator module paths are compatibility imports.
Immutable releases bundle the runtime under `cli-runtime`, so production never
imports a mutable checkout. OpenCode executes OpenCode and Ollama Cloud routes.
Other subscription routes retain their selected model and authentication.
Existing Rust lane settings select a compatibility transport inside the CLI.
Task state and authorization remain in the operator and broker.

### Native suggestion filing

`open_suggestion` files through the support MCP and the game's existing suggestion API. Discord filing binds the submitter to a freshly fetched human source message; app filing binds it to the authenticated owner's unchanged request. The reply includes the native suggestion number and feedback URL. Native intake owns optional GitHub mirroring.

The support MCP needs `DISCORD_BOT_TOKEN`, `DISCORD_BOT_API_KEY`, and `AHD_GAME_API_URL`; `KEIR_OWNER_ID` must match the operator when accepting owner app submissions. Its `agentSuggestionIntake` collection retains one durable claim per source. A timed-out submission is held for receipt inspection rather than retried as a new suggestion.

Ticket answers request `delivery_mode: reply`, which creates a new channel message. Background milestones retain `card` delivery. Release the support MCP's new write schema before activating an operator that requests reply delivery or suggestion intake.

### Progressive chat context and activity

Literal greetings use a compact brief without a classifier call, notebook recall or unrelated task context. Jev's existing bundled intake decision can choose `focused` for other simple conversation turns; uncertain decisions, attached evidence, voice, tickets and coding retain the full path.

Compact sessions expose `load_context` and `call_tool`. Context is paged; a model can discover an original tool's schema and invoke it in the same multi-turn activation. The dispatcher only accepts tools from that session's original role-filtered grant and keeps normal broker checks, cancellation and completion guards. Skills respect the owner's configured selection. Loading context does not grant authority or turn a chat into a coding session.

`activation_context` and usage records distinguish preflight time, provider time, brief/context size and initial tool-schema size. These measurements diagnose latency; smaller prompts alone are not a wall-clock speed guarantee. Tool activity carries a stable call ID, source, operation, presentation label and state. Replies retain completed activity once; the live chat projection excludes those already-delivered calls.

# Ticket resolution performance

Ask Keir for ticket performance using the owner-only `ticket_performance` tool
(`days`, default 30), or read the authenticated operator endpoint
`GET /v5/performance?days=30`. The read-only `bin/keir-metrics.js` report also
includes lifetime ticket performance from its ledger and usage files.
The admin Keir hub shows the same metrics with 7, 30 and 90 day windows,
model contributions and individual ticket outcomes.

The report includes mean, median, p90/p95, min/max and sample counts for elapsed
resolution time, model turns, activations and cost per ticket, plus daily trends
and provider/model contributions. Resolution time starts at canonical ticket
creation; pickup time starts at Keir's first attempt on the ticket.
The selected window applies to resolution dates and includes all logged work
through resolution, including earlier conversations after reopening, coding
children and the activation that closes it. Reopening never resets work costs.
Turns are model turns, not game turns or player messages. A mixed-model ticket
appears in each contributing model's group, so those counts are not additive.

Only a canonical support resolution receipt establishes success. Deleted
channels, finished tasks, proposed answers and merged duplicates do not count.
The tracker polls a bounded number of known tickets per scan, including old done
tasks, to discover external closures and backfill historical outcomes. It reports
unobserved tickets while that backfill proceeds. Reopened conversations stop
counting as current successes; their previous evidence remains in the ledger.

When closing for Keir, call `support_resolve` with
`attribution: { agent: "keir", jobId: "<resolver job, if known>", evidence: "<verified fix or answer>" }`.
Keir supplies its own attribution automatically when the support server supports
it. Attribution survives a different closer or delivery retry, and is archived
when the ticket reopens. Historical Keir resolution submissions also establish
credit. Other canonical closures after Keir work are reported separately as
assisted, so a human fix does not silently become a Keir resolution.

Actual billed USD, CLI notional USD and API-equivalent token estimates are
separate. Subscription charges cannot be allocated from tokens. Unknown models,
missing usage or missing turns remain unknown, with coverage counts and known
cost subtotals exposed. Existing usage-log retention limits historical coverage;
the tracker cannot reconstruct missing activations or unlogged external work.

### Release efficiency

Use the owner-only `release_efficiency` tool (`days`, default 30), authenticated
`GET /v5/efficiency?days=30`, or the version comparison in the admin Keir hub.
The read-only CLI is `node bin/keir-efficiency.js ledger.json usage.jsonl
[releases.jsonl] [events.db] [releases-directory]`.

Each new activation records the immutable running build's version and SHA,
host tool-call count and measured empty-run evidence. The build is captured
at process setup, so a later release symlink change cannot relabel an in-flight
activation. Thrown and interrupted runs also retain that identity. Source
checkouts without a `RELEASE` file stay unknown rather than using a package
version as deployment evidence.

Historical rows can join read-only event-sink activation receipts with the same
job, compatible attempt and a timestamp within two seconds. Conflicting release
identities stay unknown. A release flip timestamp alone is never enough.
`KEIR_RELEASE_HISTORY_FILE` and `KEIR_RELEASE_DIRECTORY` override historical
metadata locations; the conventional immutable release layout is detected by
default. SQLite history reading requires Node 22 or newer.

Exact versions report distinct tickets worked and Keir-credited resolutions
completed under that version. Minor versions form automatic significant
milestones, with additional named patch milestones in `versionefficiency.js`.
The report separates matched task/provider/model work, pricing coverage,
zero-token activity and complete single-milestone ticket samples. Lifetime
ticket costs retain work from earlier versions. Observation spans differ and
ticket difficulty remains uncontrolled; neither raw ticket counts nor normal
activation returns prove a version is more efficient at resolving problems.

## Stability (8.4): watchdog, sweeper, trust report, kill switch

- **Kill switch**: `node bin/keir-killswitch.js on "reason" | off | status` (file `/var/lib/keir-operator/kill-switch`, JSON `{"reason","until"}` or free text). Read every second, no restart needed. Refuses replies, all MCP writes, merges, promotions, heals; stops new activations; holds channel posts.
- **Limits**: `/var/lib/keir-operator/limits.json` `{"deploysPerDay":3,"healsPerDay":5}` (env `KEIR_LIMIT_DEPLOYS_DAY`, `KEIR_LIMIT_HEALS_DAY`). Rolling 24 hours.
- **Change class**: `changeClass` on the github tool's merge and promote. `rule`, `balance`, `economy-behaviour` need the owner's recorded approval (`KEIR_GATED_OWNER_IN_PERSON=1` refuses the cofounder's on-behalf button too).
- **Sweeper**: `lib/operator/sweeper.js`, `KEIR_SWEEPER=0` disables. **Trust report**: `lib/operator/trustreport.js`, `POST /v5/trust/report` forces one now.
- **Guardian**: `deploy/keir-guardian.service|timer`, `bin/keir-guardian.js [--dry-run]`, status `/var/lib/keir-guardian/status.json`. `touch /var/lib/keir-guardian/disabled` makes it do nothing.
- **Check everything**: `GET /v5/trust/status` (admin token) returns the kill switch, limits, periodic job health, sweeper and last report.
