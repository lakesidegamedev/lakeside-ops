# Agent coordination pilot

Keir remains the developer-facing agent in Discord. The coordinator stores one assignment for a substantial, verifiable outcome and a mailbox for each enrolled agent. It has no model, runner launcher, Discord credentials, or production permissions. Keep the existing Kanban as the authority for work outside the pilot.

## Start the coordinator

Use Node 22.13 or newer. Run `node apps/coordination/server.js` with these environment variables.

| Variable | Value |
|---|---|
| `COORD_DB` | Path to a persistent SQLite database in a service-owned directory |
| `COORD_CREDENTIALS` | Path to a service-readable private JSON file |
| `COORD_PORT` | Loopback port, defaults to 9788 |

The private JSON file is an array of entries with `id`, `role` (`keir` or `worker`), `project`, and `token`. Generate a separate 32-byte random token per entry and keep the file outside the repository. Use distinct worker IDs for concurrent runners. Give a successor the same identity only when it replaces that identity on purpose. Rotation takes effect on coordinator restart. Back up the database using SQLite's online backup method and test restoration before the pilot. For systemd hosts, use the [example unit](deploy/agent-coordination.service). Stage the repository release under `/opt/agent-coordination/current` and install the credential file as root-owned mode 0600. Expose one exact HTTPS route through the reverse proxy and rewrite it to upstream `POST /v1`. Set the client base URL so appending `/v1` reaches that route. The coordinator's own listener stays on loopback.

## Enable the Keir bridge

Set `KEIR_COORD_URL`, `KEIR_COORD_TOKEN`, `KEIR_COORD_CHANNEL` (private staff channel ID), and `KEIR_COORD_DEVELOPERS` (comma-separated Discord user IDs) on the slim Keir service. Use a single pilot project credential. The bridge also requires Keir's existing engineering access for the caller. The channel must be private to people cleared for the pilot project. Review the allowlist before adding developers. Unset the URL to disable the bridge. Set `"intake": false` on Keir's credential and restart the coordinator to pause new assignments while keeping work and answers available.

In the pilot channel, mention Keir and ask in one sentence.

```text
@Keir take on improving turn performance while preserving the game outcomes.
```

Include any special constraints or acceptance criteria in the request if they matter. Keir uses normal project and approval rules by default. Reply to Keir's acknowledgment with “Any update?” to check that project. You can also ask “How’s my project going?” to check your latest project.

When Keir asks a worker's question, the requesting developer replies directly to that Discord message. Results are delivered as replies to the original request. Routine checkpoints and worker mail stay internal. Use the existing approval path for privileged work.

## Enroll a worker

Give the existing runner the coordinator URL and that worker's token through secret configuration. Its normal launch and provider controls still apply. Attach this guide to each newly enrolled agent at launch and tell it to claim through the coordinator before working on an assignment from Discord.

1. At launch and between turns, use the CLI below to check `inbox`. Persist context before acknowledging a direct message with `acknowledge {"message":123}`.
2. Call `claim {}` when ready for a project. A null result means the queue has no eligible work. Keep the returned task ID and claim token during this run. Renew the 15-minute claim before it expires. For a tool call spanning that window, arrange for the controlling runner to renew while it can verify the worker is still running.
3. Manage the project's internal steps yourself. At meaningful milestones, save `checkpoint` with its task ID, claim, progress, next step, and recoverable artifact. Keep unpublished work on an approved private branch or shared storage before offering a handoff. Fetch task messages with `inbox {"task":"…","after":0}` and keep the last processed message ID for pagination.
4. Save a checkpoint before `question` with task ID, claim, and body. Specify `to` for one internal recipient or omit it to route the question through Keir. For internal questions, respond using `reply` with the question ID and body. Parking releases the current claim. The matching answer makes the assignment claimable by its lead again.
5. For a deliberate handoff, call `handoff` with task ID, claim, and the next worker's ID in `to`. Their next claim accepts the handoff. For an expired run, explicitly claim by task ID after verifying the checkpoint and reconciling any outstanding effects. A disconnected machine may still be running a command.
6. Call `finish` with task ID, claim, summary, and evidence. Keir sends the result to the original Discord conversation.

Use a new stable idempotency key for each operation and repeat it for retries of that same operation. Use a fresh key for a new poll or claim attempt. Keep the token and claim out of Discord and logs.

```sh
python3 apps/coordination/cli.py inbox
python3 apps/coordination/cli.py claim claim-input.json claim-run-2026-12-02-01
python3 apps/coordination/cli.py checkpoint checkpoint-input.json checkpoint-project-01
```

Set `COORD_URL` and `COORD_TOKEN_FILE` in the worker profile. The file should be readable only by the worker account. `COORD_TOKEN` is also supported for managed environments. The second CLI argument is an input JSON file or `-` for stdin. Read operations need no idempotency key. For writes with empty input, use a file containing `{}`.

## Pilot acceptance

Run the focused automated test with `node --test apps/coordination/coordination.test.js`. For live enrollment, use one low-risk project and one lead at a time. Verify Discord intake, a quiet checkpoint, an exact reply that makes the assignment ready, a handoff across two hosts, and a final result in the original conversation. Stop the coordinator and confirm ordinary Keir conversation and support still work. Leave the existing inbox and production Kanban migration outside this pilot.
