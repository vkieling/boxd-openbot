![boxd-openbot: OpenBot servers on boxd microVMs (unofficial community CLI)](assets/banner.png)

# boxd-openbot

**Unofficial. This project is not made by, affiliated with, or endorsed by boxd (Azin Tech Operating Company B.V.) or OpenBot (nightly-labs).**

`boxd-openbot` runs an [OpenBot](https://github.com/nightly-labs/openbot) server
on a [boxd](https://boxd.sh) machine. An OpenBot server is a remote host of your
OpenBot account: you open the OpenBot desktop, iPhone or web app, and the agents
you launch from it run on the boxd machine, each with its own browser on a
virtual display, isolated from your computer. The CLI creates the machine,
installs OpenBot with OpenBot's public installer, signs the server in with a
one-time claim if you give it one, and saves checkpoints and snapshots so you
can roll back or make more servers. A boxd machine is a full Ubuntu 24.04 VM
(KVM microVM) with systemd, which OpenBot's installer needs.

## Demo

A live, signed-in OpenBot server cloned into a second server, agents
included, with one claim. The fork wait is sped up 4×.
([MP4 version](assets/demo-fork.mp4))

![boxd-openbot fork kind-foam kind-foam-2 --reidentify](assets/demo-fork.gif)

The same clone, started from a chat: an OpenBot agent on `kind-foam` clones its
own server with the [`openbot-clone` skill](#skills); the new server appears in
the app and as a boxd machine. Waits are sped up.
([MP4, 81 s](assets/demo-openbot-clone.mp4))

## Install

The package is not on npm yet. Install it from GitHub:

```bash
npm install -g https://github.com/vkieling/boxd-openbot/archive/refs/heads/main.tar.gz
```

Or run it without installing:

```bash
npx https://github.com/vkieling/boxd-openbot/archive/refs/heads/main.tar.gz --help
```

npm 11 may warn that it skipped the install script of `protobufjs`, a
dependency of the boxd SDK. The CLI doesn't need that script, so you can ignore
the warning. Install from the tarball URL above, not with `github:…`: npm 11
leaves global installs from git half extracted.

Requires Node.js 22.19 or newer. The package also exports the TypeScript API
that the CLI uses: `createBoxdApi`, the command functions, and the claim and
status helpers.

## API key

Create a key at [app.boxd.sh/keys](https://app.boxd.sh/keys), or with the boxd
CLI:

```bash
boxd auth keys create boxd-openbot --expires-in-secs=86400
```

Then export it:

```bash
export BOXD_API_KEY="bxd_..."
```

`--help` and `--dry-run` work without a key.

## Quick start

```bash
boxd-openbot create my-openbot --always-on
```

`create` makes a new `2x8` machine (or the size you pass with `--size`), waits
up to 120 seconds until it is ready, turns off boxd's idle sleep because of
`--always-on`, saves a `pre-openbot` checkpoint, installs OpenBot, checks
`sudo openbot status`, saves an `openbot-installed` checkpoint, and prints the
next steps.

The server is installed but not signed in yet. Sign in over SSH:

```bash
ssh my-openbot.boxd
sudo openbot login --name my-openbot
```

`openbot login` emails you a one-time code, so it needs an interactive
terminal. Then open the OpenBot app: the server shows up in your server list
and you can launch agents on it.

OpenBot server names are 6 to 32 characters (see [Limits](#limits)). With a
shorter or longer machine name, `create` leaves the server name at OpenBot's
default and tells you how to rename it with `sudo openbot name <name>`.

### Sign in with a claim instead

A claim signs the server in without an email code or a terminal. In the
OpenBot app choose **Add server** > **Other options** > **New server on
another computer**. It shows a command that contains a one-time claim. Save only the
claim value in a file only you can read (mode `600`), for example with an
editor, or export it in an environment variable:

```bash
boxd-openbot create my-openbot --claim-file ~/.config/openbot/claim --always-on
```

```bash
export OPENBOT_CLAIM="..."
boxd-openbot create my-openbot --claim-env OPENBOT_CLAIM --always-on
```

Pass one of `--claim-file` and `--claim-env`, not both. The installer redeems
the claim inside the machine, waits until the server is online, and `create`
then verifies it. A claim works once and expires after 15 minutes; make a new
one in the app if it fails. There is no `--claim` option on purpose: the claim
never goes on a command line or into shell history.

Without a claim the server is installed and left unsigned in. `create` prints
`ssh` and `openbot login` for it when you want to do that part by hand.

### Make a template

Bake a fresh, not-yet-signed-in server and start new servers from the snapshot:

```bash
boxd-openbot bake my-openbot openbot-template
boxd-openbot create my-openbot-2 --from-snapshot openbot-template --claim-file ~/.config/openbot/claim
```

A snapshot of a signed-in server copies its OpenBot identity to every machine
made from it. `bake` warns when the server is signed in; read
[SECURITY.md](SECURITY.md) before you bake one.

### Clone a running server

To copy a signed-in server, agents included, into a second server that is
registered separately in your OpenBot account, use `--reidentify` with a claim:

```bash
boxd-openbot fork my-openbot my-openbot-2 --reidentify --claim-file ~/.config/openbot/claim
```

`--reidentify` requires `--claim-file` or `--claim-env`. It first sets the
source's boxd egress allowlist to boxd only, which blocks OpenBot's account
service on the source and leaves it offline from OpenBot for about 1 s (no
disconnect; the source's original allowlist is always restored in a `finally`).
It forks while that allowlist is in place, so the copy inherits it and its
copied OpenBot process cannot reach OpenBot's account service with the old
identity. On the copy, offline, it signs out locally (`openbot logout` can't
reach OpenBot from there, so the source's session is not revoked), stops
`openbot`, moves the copied server ID/key pair, session and analytics install
ID to `/var/lib/openbot/identity-from-<SRC>`, regenerates the machine-id,
restarts journald and starts `openbot` again. Signing out alone is not enough:
the server ID and key pair stay, and OpenBot's account service then revokes
both servers' sessions. It then restores the source's original egress on the
copy and restarts `openbot` (`sudo systemctl restart openbot`) so it starts
fresh with internet. Before sending the one-time claim, it polls
`sudo openbot status` every 2 s for up to 90 s until `Account: signed out` and
`Server: unconfigured` appear with no loading/error state on 3 consecutive
polls; sending a claim while OpenBot is still loading or in error refuses it.
It signs the copy in with the claim as `NEW`, verifies with
`sudo openbot status` that the copy is signed in and the source is still
signed in and online, and prints both. The agents, chats and files were copied,
and the new server appears in the OpenBot app as `NEW`. If the CLI itself runs
inside the source VM, the copied CLI process sees the new hostname and exits
silently without doing anything else. If the copy never becomes ready or the
claim login fails, the copy is kept with its old identity removed and only the
sign-in missing: do not fork again; get a NEW claim and run
`boxd-openbot signin NEW --claim-file PATH` (or `--claim-env VAR`). If another
step fails after the fork, the copy is left for inspection with its OpenBot
stopped or offline and its identity backup at
`/var/lib/openbot/identity-from-<SRC>`, and the output says how to destroy it.

## Commands

| Command | What it does |
| --- | --- |
| `create NAME [--size 1x4\|2x8\|4x16\|8x32] [--from-snapshot SNAP] [--claim-file PATH \| --claim-env VAR] [--always-on] [--delete-after DUR\|CRON] [--no-checkpoint] [--with-clone] [--dry-run]` | Create a machine, install OpenBot, save checkpoints, print next steps. `--with-clone` then runs the enable-clone setup on the new machine |
| `enable-clone NAME [--version REF] [--dry-run]` | Prepare an existing machine for agent-driven cloning: install `boxd-openbot` and the packaged skill for user `openbot` in `~/.local` and the three skill folders; check the account secret `OPENBOT_BOXD_API_KEY`; read its placeholder from the machine's exec env (never printed); write `/etc/systemd/system/openbot.service.d/boxd-key.conf` (mode 600) with the placeholder and boxd's egress CA; restart OpenBot only if the drop-in changed (running chats are interrupted). `REF` is a commit SHA or tag for the tarball and packaged skill (default `main`) |
| `doctor [NAME] [--json]` | Check clone setup. Inside a boxd machine (no NAME; reads `/etc/boxd/vm_name`): CLI version, skill files, `OPENBOT_BOXD_API_KEY` and `NODE_EXTRA_CA_CERTS` in env with the CA file, boxd reachable, egress change allowed (no-op `setEgressAllow`), and a free machine slot. With NAME from outside: CLI, skill files, service drop-in with both keys, and the account secret. Prints ✓/✗ with a one-line fix each; exit 0 only when all pass |
| `fork SRC NEW [--delete-after DUR] [--claim-file PATH \| --claim-env VAR] [--reidentify] [--force] [--dry-run]` | Without `--reidentify`, check OpenBot on SRC (refuse a signed-in server unless `--force`), fork the machine, optionally sign the fork in with a claim, print next steps. With `--reidentify` (requires a claim), clone a signed-in server, agents included, into a separately registered server: fork with OpenBot blocked, reset the copy's identity and machine-id, restore egress, restart OpenBot, wait until it is ready for a claim, sign in, verify both |
| `signin NAME [--claim-file PATH \| --claim-env VAR] [--dry-run]` | Sign an installed, not-signed-in OpenBot server in with a one-time claim. Refuses an already signed-in server (`sudo openbot logout` is not done automatically), waits until `sudo openbot status` is ready for a claim (`Account: signed out`, `Server: unconfigured`, 3 polls), logs in with the claim on stdin, verifies. Use with a NEW claim to finish a `fork --reidentify` copy whose sign-in is missing |
| `bake NAME SNAP [--dry-run]` | Check OpenBot on the machine, warn if signed in, save a snapshot as `SNAP` |
| `status NAME [--json] [--dry-run]` | Show the machine's boxd state and `sudo openbot status` from inside |
| `list [--json] [--dry-run]` | Table of machines labelled `app=openbot` (alias: `ls`) |
| `logs NAME [-n N] [--dry-run]` | Last `N` lines (default 100) of `openbot.service` from the journal |
| `destroy NAME [-y] [--dry-run]` | Delete the machine and its disk; asks first unless `-y` is given (alias: `rm`) |

Flags:

| Flag | What it does |
| --- | --- |
| `--size <size>` | `1x4`, `2x8`, `4x16` or `8x32` (vCPU x GiB of memory). Default: `2x8`. Not allowed with `--from-snapshot`, because a snapshot keeps the size it was saved at |
| `--from-snapshot <snap>` | `create`: start from a boxd snapshot, such as one saved with `bake` (a name, `name@version` or id) |
| `--claim-file <path>` | `create`, `fork`, `signin`: read a one-time OpenBot claim from the first line of a file |
| `--claim-env <var>` | `create`, `fork`, `signin`: read the claim from an environment variable |
| `--always-on` | `create`: set boxd's idle suspend and hibernate timeouts to 0 so the machine never sleeps. Costs more |
| `--delete-after <dur\|cron>` | `create`: let boxd destroy the machine after a duration (`3600`, `90m`, `2h`, `7d`) or at a UTC cron time (`"0 18 * * *"`). `fork`: a duration only. Wall clock, and irreversible |
| `--reidentify` | `fork`: clone a signed-in server, agents included, into a separately registered server. Requires `--claim-file` or `--claim-env`. Temporarily blocks OpenBot on the source (about 1 s offline), resets the copy's copied identity and machine-id, restores egress, restarts OpenBot, waits until the copy is ready for a claim, signs the copy in with the claim, and verifies both servers. If the copy is not ready or the claim fails, use `signin NEW` with a NEW claim; do not fork again |
| `--force` | `fork`: without `--reidentify`, fork a source machine that is signed in to OpenBot (or whose OpenBot status could not be determined) anyway; the fork copies the signed-in server identity |
| `--no-checkpoint` | `create`: skip the `pre-openbot` and `openbot-installed` checkpoints |
| `--with-clone` | `create`: after the normal OpenBot install, run the same setup as `enable-clone NAME` on the new machine (CLI and skill for `openbot`, secret placeholder drop-in, restart OpenBot; running chats are interrupted) |
| `--version <ref>` | `enable-clone`: git ref for the CLI tarball (`https://github.com/vkieling/boxd-openbot/archive/<REF>.tar.gz`) and the packaged skill; default `main`, or a commit SHA/tag |
| `--dry-run` | Check local inputs and print what would run instead of calling boxd; the claim shows as `<redacted>` and the clone placeholder is `<placeholder>` |
| `--json` | `status` and `list`: print JSON instead of text. `status --json` returns the machine fields plus the parsed OpenBot status |
| `-y`, `--yes` | `destroy`: skip the confirmation; required when stdin is not a terminal |
| `-n <lines>` | `logs`: number of journal lines, 1 to 100000 (default 100) |

`--dry-run` and `--json` work before or after the command name.
`boxd-openbot --help` lists the commands, and
`boxd-openbot <command> --help` lists the flags that command takes.
`boxd-openbot --version` prints the version.

## Environment

| Variable | What it does |
| --- | --- |
| `BOXD_API_KEY` | boxd API key (`bxd_...`) |
| `BOXD_TOKEN` | Accepted instead of `BOXD_API_KEY` |
| `OPENBOT_BOXD_API_KEY` | Used when `BOXD_API_KEY` and `BOXD_TOKEN` are not set. boxd reserves `BOXD_*` names, so store a key for a machine under this name: `boxd env set OPENBOT_BOXD_API_KEY --secret --domains boxd.sh,*.boxd.sh --scope private`. The machine then holds only a placeholder, and boxd adds the real key on requests to boxd.sh. `fork --reidentify` needs a key from inside a machine: the machine's own credential may not change egress |
| `BOXD_REGION` | Region for new machines, for example `fra` or `nyc` |
| `BOXD_BASE_URL` | boxd API base URL; defaults to production |

## Errors

| What happened | What you get |
| --- | --- |
| No API key | `not authenticated: set BOXD_API_KEY or BOXD_TOKEN`, with where to create a key; nothing is created |
| boxd refused the key or a boxd call failed | the boxd error and a non-zero exit code |
| A new machine is not ready within 120 seconds | `create` fails and deletes the machine again; if boxd refuses the delete, the error prints the `destroy` command |
| `--size` is not `1x4`, `2x8`, `4x16` or `8x32` | an error listing the four sizes; nothing is created |
| `--size` together with `--from-snapshot` | an error saying the two cannot be combined; nothing is created |
| Both claim flags, a missing claim file, or an empty or malformed claim | a local error before anything is created; the claim value is not printed |
| `--delete-after` is not a duration, or `fork --delete-after` gets a cron expression | an error saying what is accepted; nothing is created |
| `fork` on a signed-in server (or when its OpenBot status cannot be determined) without `--reidentify` or `--force` | refused; nothing is forked; the error points to `bake` + `create --from-snapshot`, `--reidentify` with a claim, or `--force` |
| `fork --reidentify` without a claim | refused before calling boxd; pass `--claim-file` or `--claim-env` |
| `fork --reidentify` fails after the fork (cleanup, egress restore, restart) | the copy stays with OpenBot stopped or offline for inspection; the error prints the identity backup at `/var/lib/openbot/identity-from-SRC` and how to destroy the copy; the source's egress is restored |
| `enable-clone` without the `OPENBOT_BOXD_API_KEY` secret | still installs the CLI and skill, prints the exact one-time `boxd auth keys create` and `boxd env set` commands, and says to re-run `enable-clone` once the secret exists |
| `enable-clone` secret exists but the machine's exec env has no placeholder | explains that boxd injects secret placeholders at exec time (so machine age is not the cause); check the secret is private for the org, the machine is private (not shared), and the secret is named `OPENBOT_BOXD_API_KEY`, then re-run |
| `doctor` reports ✗ | prints a one-line fix for each failed check (for example `run \`boxd-openbot enable-clone NAME\` on your computer` or the one-time key+secret commands); the skill stops before asking for a claim until every check passes |
| Claim refused / server not ready for a claim | do not re-fork or destroy the copy: check `boxd-openbot status NEW`, get a NEW claim, and run `boxd-openbot signin NEW --claim-file PATH` (or `--claim-env VAR`). For a `fork --reidentify` copy only the sign-in is missing; a claim sent while OpenBot was loading/error is one-time and needs a replacement |
| OpenBot's installer fails | `create` stops with the installer's output. The machine stays; the error prints how to inspect it, destroy it, and roll back to `pre-openbot` when that checkpoint was saved |
| `sudo openbot status` fails after the install | `create` fails with the command's output; the machine stays, with the rollback hint when a `pre-openbot` checkpoint was saved |
| A claim is expired or already used | OpenBot's installer rejects it (`server_claim_invalid`); make a new claim and create a new machine, or destroy the old one first |
| `bake` on a machine without a working OpenBot | an error from `sudo openbot status`; no snapshot is saved |
| `destroy` without `-y` when stdin is not a terminal | refused; nothing is deleted |
| Machine not found (`status`, `logs`, `bake`, `fork`, `destroy`) | an error saying the machine was not found |
| Unknown command, option or flag | the usage line on stderr, exit code 2 |

## Limits

| | Limit |
| --- | --- |
| Machines | one VM per OpenBot server, account and trust boundary; a fork is a full second machine. A boxd org without a payment method can have 2 machines, so `fork` and a second `create` can fail there with boxd's limit message |
| Machine size | `1x4`, `2x8` (default), `4x16` or `8x32` (vCPU x GiB), up to your org's quota. A snapshot keeps the size it was saved at |
| Machine ready | `create` waits up to 120 seconds; boxd machines usually boot in about a second |
| OpenBot server name | 6 to 32 characters: letters, digits, `.`, `_` and `-`, starting and ending with a letter or digit. A boxd machine name outside that rule still works, but OpenBot keeps its default server name and `create` tells you how to rename it with `sudo openbot name <name>` |
| Claim | works once and expires after 15 minutes (OpenBot's rule) |
| Checkpoints | `pre-openbot` and `openbot-installed`, one pair per machine created; boxd keeps up to 10 checkpoints per machine, and they are deleted with the machine |
| Hibernation | a hibernated machine wakes only on a new boxd connection, such as SSH or an exec from this tool. The OpenBot relay does not wake it, so with the default idle timers a server can go to sleep and stop answering the app until you connect. `--always-on` keeps it awake 24/7. Cost trade-off: the VM then bills for as long as it exists, with none of the idle-hibernation savings |
| Delete-after | wall clock; fires even while the machine is hibernated, and cannot be undone. `create` takes a duration or a cron expression; `fork` takes a duration only |
| Logs | the last `N` lines of `openbot.service` from the machine's systemd journal (default 100, at most 100000) |
| Fork | copies the source machine as it is, including its running processes. Without `--reidentify`, `fork` refuses a signed-in OpenBot server unless `--force`, because the fork copies the server's account session and keyring and both machines would claim to be the same identity; fork a not-signed-in server and sign the fork in with a claim instead. With `--reidentify`, the source stays signed in while the copy's copied server identity files are moved aside and the copy gets a new machine-id and its own claim sign-in; the source is offline from OpenBot for about 1 s during the fork, and the copy restarts OpenBot with internet and waits until `Account: signed out`/`Server: unconfigured` is stable for 3 polls before the claim is sent. If the copy never becomes ready or the claim fails, only the sign-in is missing: use `boxd-openbot signin NEW` with a NEW claim and do not fork again |

## How it works

`boxd-openbot` talks to boxd from your computer through `@boxd-sh/sdk` and
runs setup commands in the machine over the boxd exec API (`bash -lc`, as the
`boxd` user).

| Step | What boxd provides |
| --- | --- |
| Machine | a KVM microVM: full Ubuntu 24.04 with systemd, its own disk and outbound network. OpenBot's installer needs systemd and an apt-based distribution, so it runs unmodified |
| Labels | every machine `create` or `fork` makes carries `app=openbot` and `created-by=boxd-openbot`. `list` asks boxd for machines labelled `app=openbot`, so it also shows machines that only carry that label |
| Ready wait | `create` waits up to 120 seconds until the new machine is ready |
| `--always-on` | sets the machine's idle suspend and hibernate timeouts to 0 |
| `pre-openbot` checkpoint | a memory and disk save point taken after the machine is ready and before OpenBot's installer runs (skipped with `--no-checkpoint`). Restore it in place with `boxd machine checkpoint restore NAME pre-openbot -y`; the machine reboots into that state and later work is lost |
| Install | OpenBot's public installer (`scripts/install-server.sh` from the OpenBot repository) is fetched with `curl` inside the machine over exec and piped to `sudo bash -s`. If the image already has `openbot` on its path and no claim is given, the install is skipped |
| Claim | with a claim, the CLI sends `OPENBOT_CLAIM=<claim>` once on the exec connection's stdin. The remote command reads that first line and feeds it to `sudo bash -s` ahead of the installer, with `--name NAME` when the machine name is a valid OpenBot server name. The claim is never an argument, an environment variable, or output; installer output is redacted for it |
| `openbot-installed` checkpoint | taken after `sudo openbot status` succeeds (skipped with `--no-checkpoint`): the known-good state for this machine |
| `bake` | reads `sudo openbot status`, warns that the snapshot copies the server's data and, if the server is signed in, that it copies the server's identity, then saves the machine's memory and disk as a named boxd snapshot. Saving the same name again makes a new version; `name@version` selects one |
| `--from-snapshot` | boots a new machine from a snapshot and keeps the snapshot's size. On a snapshot that already has OpenBot, a claim re-runs the installer to redeem it |
| `fork` | runs `sudo openbot status` on `SRC` before forking. If `SRC` is signed in to OpenBot, it refuses (exit 1) because the fork copies the signed-in server identity (account session + keyring), so both machines would claim to be the same server: bake a server that is not signed in and `create --from-snapshot`, use `--reidentify` with a claim to clone it as a separate server, or pass `--force` to fork anyway and print the identity warning. If `SRC` is signed out, it forks and, with `--claim-file`/`--claim-env`, signs the fork in with `sudo -u openbot -H openbot login --claim --name NEW` (the claim travels only on stdin), verifies `sudo openbot status`, and prints next steps; without a claim it prints ssh and `sudo openbot login` steps for the fork. If `NEW` is not a valid OpenBot server name, `--name` is omitted and the output says how to rename it. A source without OpenBot (non-zero status with no status output) becomes a plain machine fork; an exec error refuses unless `--force` is given |
| `fork --reidentify` | requires a claim and clones a signed-in server, agents included, into a separately registered server. It reads `getEgressAllow(SRC)`, temporarily sets `SRC` egress to `BOXD_ONLY` (`boxd.sh`, `*.boxd.sh` plus the host of `BOXD_BASE_URL`/`BOXD_API_URL` when set) so the copied OpenBot process cannot reach the account service with the old identity, forks with `SRC`'s labels and `--delete-after`, and restores `SRC`'s original allowlist in a `finally` (about 1 s offline from OpenBot; the copy inherits `BOXD_ONLY`). If the CLI runs inside the source VM and its hostname now equals `NEW`, it is the duplicate in the copy and exits 0 silently. On the copy it runs one root `sudo bash -s` script that signs out locally (`openbot logout`, which can't reach OpenBot from the copy, so the source's session is not revoked), stops `openbot`, moves `openbot-team-server-v2.json`, `openbot-central-auth-v1.bin` and `openbot-analytics-install-id-v1.json` from `/var/lib/openbot/.config/OpenBot` to `/var/lib/openbot/identity-from-SRC`, regenerates `/etc/machine-id` (and its dbus link), restarts `systemd-journald`, starts `openbot` and waits up to 60 s for `openbot status` to answer signed out or unconfigured. It then sets the copy's egress to `SRC`'s original allowlist and restarts OpenBot (`sudo systemctl restart openbot`) so it starts fresh with internet. Before sending the claim it polls `sudo openbot status` every 2 s for up to 90 s until `Account: signed out` and `Server: unconfigured` appear with no loading/error state on 3 consecutive polls (`waitUntilReadyForClaim`). It signs the copy in through the same `signInWithClaim` path as `signin` (claim only on stdin, output redacted; `--name` omitted for an invalid OpenBot server name), verifies `sudo openbot status` on the copy and on the source (still signed in and online), prints both and says the agents, chats and files were copied and the new server appears in the OpenBot app as `NEW`. If the copy never becomes ready or the claim login fails, it keeps the copy with its old identity removed and only the sign-in missing, exits 1 without forking again or deleting it, and says to get a NEW claim and run `boxd-openbot signin NEW --claim-file PATH` (or `--claim-env VAR`). Other failures after the fork leave the copy for inspection, print the identity backup path and how to destroy it, and do not touch the source beyond the egress restore |
| `signin` | checks `sudo openbot status` on `NAME`; if already signed in, refuses (exit 1) and says `sudo openbot logout` would be needed and is not done automatically. Otherwise waits with `waitUntilReadyForClaim` (every 2 s, up to 90 s, 3 consecutive polls showing `Account: signed out` and `Server: unconfigured` with no loading/error), runs `sudo -u openbot -H openbot login --claim --name NAME` (claim only on stdin, output redacted; `--name` omitted for an invalid OpenBot server name), verifies `sudo openbot status` shows signed in, and prints next steps. It is the recovery path for a `fork --reidentify` copy whose sign-in is missing: use a NEW claim |
| `status` and `logs` | machine fields from boxd (`status --json` adds the parsed OpenBot status), then `sudo openbot status` or `sudo journalctl -u openbot.service -n N --no-pager` through exec |
| `destroy` | deletes the machine and its disk. Checkpoints live on the machine and go with it; snapshots survive |

## Examples

Each script runs against real boxd and destroys the machines it creates when it
exits (pass `--keep` to keep them). They use `npx https://github.com/vkieling/boxd-openbot/archive/refs/heads/main.tar.gz` by default; set
`BOXD_OPENBOT_BIN` to run another command, for example a local build.

- [`examples/quickstart.sh`](examples/quickstart.sh): creates a `1x4` server
  with `--delete-after 1h`, shows its status, and destroys it.
- [`examples/persistent-server.sh`](examples/persistent-server.sh): creates a
  `2x8` server, hibernates it with `boxd machine hibernate` when the boxd CLI
  is installed (otherwise says so and skips that step), then shows its status.
- [`examples/parallel-forks.sh`](examples/parallel-forks.sh): creates a
  not-signed-in `1x4` base server, forks it twice, lists OpenBot machines, and
  destroys the forks and the base.

```bash
git clone https://github.com/vkieling/boxd-openbot && cd boxd-openbot
npm ci && npm run build
export BOXD_API_KEY="bxd_..."
export BOXD_OPENBOT_BIN="node dist/cli.js"
./examples/quickstart.sh
```

## Development

```bash
git clone https://github.com/vkieling/boxd-openbot && cd boxd-openbot
npm install
npm run check      # lint, typecheck, unit tests, offline build and CLI check
BOXD_E2E=1 BOXD_API_KEY=bxd_... npm run test:live   # creates and deletes small machines
```

`npm run check` needs no key and no network. It runs Biome (lint and format),
`tsc`, the unit tests against an in-memory fake boxd API, and a load test that
builds `dist/` and runs `--help` and a `--dry-run`.

`npm run test:live` creates and deletes small machines against real boxd, and
deletes every machine it creates. It runs against production unless
`BOXD_BASE_URL` is set, and runs only when `BOXD_E2E=1` and a key are set.

## Skills

[`skills/openbot-clone/SKILL.md`](skills/openbot-clone/SKILL.md) is an agent
skill for an OpenBot agent running on a boxd VM. It lets the agent clone its
own OpenBot server (agents, chats and files included) into a new, separately
registered server with `boxd-openbot fork --reidentify`, signing the copy in
with a one-time claim from OpenBot's `create_server_install_command` tool.
You approve that tool call once in the chat; you never copy the claim yourself.
The skill is shipped inside the npm package and copied from the installed
package, so the CLI and skill always come from the same ref.

The clone changes the machine's egress, which the machine's own boxd
credential may not do. Set up the key and secret once on your computer:

```bash
boxd auth keys create openbot-clone --expires-in-secs=86400   # copy the key
boxd env set OPENBOT_BOXD_API_KEY --secret --domains boxd.sh,*.boxd.sh --scope private
# (asks for the value in a terminal)
```

Then run `enable-clone` on an existing machine, or create a new one with
`--with-clone`:

```bash
boxd-openbot enable-clone my-openbot
# or, when creating the machine:
boxd-openbot create my-openbot --with-clone
```

`enable-clone` (and `create --with-clone`) does the rest on the machine via
exec as user `openbot`: installs `boxd-openbot` in `~/.local` and copies the
packaged `SKILL.md` into `~/.claude/skills`, `~/.codex/skills` and
`~/.agents/skills` (the agent CLIs OpenBot runs read those folders); checks
that the account secret `OPENBOT_BOXD_API_KEY` exists with `secrets.list()`;
reads its placeholder from the machine's exec environment (`$OPENBOT_BOXD_API_KEY`
as user boxd, never printed); writes the OpenBot service drop-in
`/etc/systemd/system/openbot.service.d/boxd-key.conf` (mode 600) with
`Environment=OPENBOT_BOXD_API_KEY=<placeholder>` and
`Environment=NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/boxd-egress.crt`;
and restarts OpenBot only if the drop-in changed (running chats are
interrupted). If the secret is missing it still installs the CLI and skill,
prints the one-time key+secret commands above, and says to re-run
`enable-clone`. The installed CLI and skill match the `--version REF` you pass
(default `main`, or a commit SHA/tag).

The skill's step 0 runs `~/.local/bin/boxd-openbot doctor` before asking for a
claim; if any check fails it stops and prints the one-line fixes. From outside
you can run `boxd-openbot doctor my-openbot` for the same check over exec, or
`boxd-openbot doctor` inside the machine as the `openbot` user; `--json` prints
`{checks:[{name,ok,detail,fix}]}` and the exit code is 0 only when all pass.

The agent pastes the claim into one shell command, so the claim stays in that
agent's tool history, as with OpenBot's own "Install from a chat". It stops
working after one use or 15 minutes.

<details>
<summary>What <code>enable-clone NAME</code> does (manual recipe)</summary>

The CLI installs `boxd-openbot` and the skill from the same ref for user
`openbot`:

```bash
sudo -u openbot -H bash -c '
mkdir -p ~/.local
npm install -g --prefix ~/.local --no-audit --no-fund \
  https://github.com/vkieling/boxd-openbot/archive/main.tar.gz
pkg="$HOME/.local/lib/node_modules/boxd-openbot"
for d in .claude/skills .codex/skills .agents/skills; do
  mkdir -p "$HOME/$d/openbot-clone"
  install -m 644 "$pkg/skills/openbot-clone/SKILL.md" "$HOME/$d/openbot-clone/SKILL.md"
done'
```

Then, once the secret `OPENBOT_BOXD_API_KEY` exists, it reads the placeholder
from the machine's exec environment as user boxd and passes it and boxd's
egress CA to OpenBot in a mode-600 systemd drop-in:

```bash
# On the machine (ssh NAME.boxd), as a user that can sudo:
sudo install -d /etc/systemd/system/openbot.service.d
printf '[Service]\nEnvironment=OPENBOT_BOXD_API_KEY=%s\nEnvironment=NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/boxd-egress.crt\n' \
  "$OPENBOT_BOXD_API_KEY" | sudo tee /etc/systemd/system/openbot.service.d/boxd-key.conf >/dev/null
sudo chmod 600 /etc/systemd/system/openbot.service.d/boxd-key.conf
sudo systemctl daemon-reload && sudo systemctl restart openbot
```

Run OpenBot's restart only when the drop-in changed; running chats are
interrupted. The placeholder is never printed (the real key never enters the
machine; boxd swaps it in for requests to `boxd.sh` and `*.boxd.sh`).

</details>

## License

This package is MIT; see [LICENSE](LICENSE).

OpenBot is licensed under the PolyForm Noncommercial License 1.0.0 (see the
`LICENSE` file in the OpenBot repository). This tool contains none of OpenBot's
code and does not redistribute it: it only downloads and runs OpenBot's public
installer on the machine you create. Your use of OpenBot is under OpenBot's
license and terms, including its noncommercial limitation, and this package
does not change that.

`boxd-openbot` is not made by, affiliated with, or endorsed by boxd or OpenBot.
