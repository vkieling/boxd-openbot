# Changelog

## 0.1.0 - 2026-12-15

Initial TypeScript release. Replaces the bash prototype kept in `legacy/`.

- `boxd-openbot` CLI and library on top of `@boxd-sh/sdk`, with one command
  per task and support for Node.js 22.19 or newer.
- `create NAME`: creates a boxd machine labelled `app=openbot` and
  `created-by=boxd-openbot`, waits up to 120 seconds until it is ready, saves a
  `pre-openbot` checkpoint, installs OpenBot with its public installer, verifies
  `sudo openbot status`, saves an `openbot-installed` checkpoint, and prints
  the next steps.
- Sizes `1x4`, `2x8`, `4x16` and `8x32` (`--size`), starting from a snapshot
  with `--from-snapshot`, and `--no-checkpoint` to skip checkpoints.
- One-time sign-in with `--claim-file PATH` or `--claim-env VAR`. The claim
  travels only on stdin to OpenBot's installer and is never printed.
- `--always-on` disables boxd's idle suspend and hibernate timeouts, and
  `--delete-after DUR|CRON` on `create` (a duration only on `fork`) sets a
  wall-clock delete timer.
- `fork SOURCE NEW_NAME`: creates a new machine from an existing one; refuses
  signed-in servers unless `--force`, and can sign the fork in with a claim
  (`--claim-file` / `--claim-env`).
- `fork SOURCE NEW_NAME --reidentify --claim-file/--claim-env`: clones a
  signed-in OpenBot server, agents included, into a separately registered
  server; briefly blocks OpenBot's account service on the source (about 1 s
  offline), forks with a boxd-only egress allowlist, moves the copied server
  identity files aside, resets the copy's machine-id, restores egress, restarts
  OpenBot on the copy and waits until it is ready for a claim (signed out and
  unconfigured for 3 stable polls, up to 90 s) before signing the copy in with
  the claim and verifying both servers.
- `signin NAME [--claim-file/--claim-env]`: signs an installed, not-signed-in
  OpenBot server in with a one-time claim after checking it is not already
  signed in and waiting until OpenBot is ready for a claim; a refused claim or
  timeout keeps a `fork --reidentify` copy and points to `signin` with a NEW
  claim instead of re-forking.
- `enable-clone NAME [--version REF]`: prepares an existing machine for
  agent-driven cloning: installs `boxd-openbot` and the packaged
  `skills/openbot-clone/SKILL.md` for user `openbot` in `~/.local` and the
  three agent skill folders, checks the account secret `OPENBOT_BOXD_API_KEY`,
  reads its placeholder from the exec env (never printed), writes the mode-600
  OpenBot drop-in with `OPENBOT_BOXD_API_KEY` and `NODE_EXTRA_CA_CERTS`, and
  restarts OpenBot only when the drop-in changed (running chats are
  interrupted). If the secret is missing it prints the one-time key+secret
  commands and says to re-run. `create --with-clone` runs the same setup after
  the OpenBot install.
- `doctor [NAME] [--json]`: checks the clone setup inside a machine (CLI
  version, skill files, `OPENBOT_BOXD_API_KEY`, `NODE_EXTRA_CA_CERTS` and CA
  file, boxd reachable, egress change permitted, free machine slot) or on a
  named machine from outside (CLI, skills, service drop-in, account secret),
  printing ✓/✗ with a one-line fix and JSON `{checks:[{name,ok,detail,fix}]}`.
- The `openbot-clone` skill starts with `doctor` and stops before asking for a
  claim when any check fails; the skill is shipped in the npm package so the
  CLI and skill match.
- `bake NAME SNAPSHOT`: warns if the server is signed in, then saves a boxd
  snapshot to use as a template.
- `status NAME`, `list`, `logs NAME [-n N]`, and `destroy NAME [-y]`.
- `--dry-run` validates inputs and prints the plan without touching boxd;
  `--json` gives machine-readable output on `status` and `list`.
- `examples/`: quick start, a persistent server hibernated through the boxd
  CLI, and parallel forks of an unsigned-in base.
- Unit tests against an in-memory fake boxd API, plus a live test
  (`npm run test:live`, opt-in with `BOXD_E2E=1`).
