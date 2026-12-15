# boxd-openbot

> **Legacy prototype.** This is the original bash implementation of `boxd-openbot`, superseded by the TypeScript CLI in the repository root (`npm install -g https://github.com/vkieling/boxd-openbot/archive/refs/heads/main.tar.gz`). It is kept for reference only and is not maintained. See the root [README](../README.md) for current usage.

Provision [OpenBot](https://github.com/nightly-labs/openbot) self-hosted servers on [boxd](https://boxd.sh) cloud VMs with one command.

```
boxd-openbot create my-openbot --always-on
```

`boxd-openbot` is a single bash script plus this README. It creates a labeled boxd machine, waits for it to boot, saves a checkpoint, installs OpenBot through OpenBot's public installer, verifies that OpenBot is up, saves a second checkpoint, and prints exactly what to do next. It can also turn a prepared server into a reusable snapshot, show status and logs, list OpenBot machines, and destroy them.

## Why

A self-hosted OpenBot server is OpenBot's headless Linux build running as `openbot.service` under systemd on Ubuntu 24.04. It has no screen: agents run on the VM, and you drive it from the OpenBot desktop/phone app or `openbot.run/app`. It needs outbound network access and a persistent home for its data (`/var/lib/openbot`, `/srv/openbot-hosted`).

Doing that by hand on boxd means creating a correctly sized and labeled machine, polling until it is running, taking a rollback checkpoint, running the installer (with a claim on stdin if you want it signed in without a TTY), checking `openbot status`, snapshotting the finished server for reuse, and remembering to clean up. `boxd-openbot` wraps all of that. boxd is a good fit: machines boot in about two seconds, `machine exec` forwards stdin and exit codes, checkpoints give cheap rollback points, snapshots act as reusable templates, labels group machines, and `--delete-after` keeps temporary servers from lingering.

Requirements:

- The external boxd CLI, authenticated (`boxd auth login`). It is found as `$BOXD`, on `PATH`, or at `~/.local/bin/boxd`.
- `bash` 3.2 or newer (the stock macOS `/bin/bash` works), `curl`, `awk`, `sed`, `grep`, `tr`.
- No `jq` or Python needed.

## Usage

```sh
# Print what would run, without touching boxd:
./boxd-openbot create demo --dry-run

# Install, leave unsigned-in, and print the ssh + email sign-in steps:
./boxd-openbot create my-openbot

# Custom size, never sleep, self-destruct in 7 days:
./boxd-openbot create my-openbot --size 4x16 --always-on --delete-after 7d

# Non-interactive sign-in with a one-time claim from the OpenBot desktop app:
./boxd-openbot create my-openbot --claim-file ~/.config/openbot/claim --always-on
./boxd-openbot create my-openbot --claim-env OPENBOT_CLAIM   # VAR already exported

# Make a reusable template from a fresh, not-yet-signed-in server, then clone it:
./boxd-openbot bake my-openbot openbot-template
./boxd-openbot create my-openbot-2 --from-snapshot openbot-template
./boxd-openbot create my-openbot-3 --from-snapshot openbot-template@2 --claim-file ~/.config/openbot/claim

# Day-to-day:
./boxd-openbot list
./boxd-openbot status my-openbot
./boxd-openbot logs my-openbot -n 50
./boxd-openbot destroy my-openbot        # asks for confirmation; -y skips it
```

`--dry-run` works globally (`boxd-openbot --dry-run list`) or after any subcommand (`boxd-openbot create demo --dry-run`). It validates local inputs, prints every boxd command the real run would execute, and redacts the claim.

### Getting a claim

In the OpenBot desktop app choose **Add server → Other options → New server on another computer**. The app shows a command containing a one-time claim (`OPENBOT_CLAIM=<claim>`). Save only the claim value to a file only you can read (`chmod 600`), or export it in an environment variable, and pass its location with `--claim-file PATH` or `--claim-env VAR`. Never paste the claim into argv (`--claim ...` does not exist here on purpose) or type it inline in your shell, where history would keep it. A claim works once and expires after 15 minutes.

## Commands

| Command                                                                                                                                       | What it does                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create NAME [--size 2x8\|4x16] [--from-snapshot SNAP] [--claim-file PATH \| --claim-env VAR] [--always-on] [--delete-after DUR] [--dry-run]` | Create the VM (label `app=openbot`), wait until `running`, optionally disable idle sleep, checkpoint `pre-openbot`, install OpenBot (with the claim if given), verify `sudo openbot status`, checkpoint `openbot-installed`, print next steps. |
| `bake NAME SNAP`                                                                                                                              | Check `sudo openbot status`, warn if the server is signed in, then `boxd snapshots save NAME SNAP`.                                                                                                                                            |
| `status NAME`                                                                                                                                 | `boxd machine get NAME --json` summary plus `sudo openbot status` via `boxd machine exec`.                                                                                                                                                     |
| `list`                                                                                                                                        | Table of machines from `boxd machine list --label app=openbot --json`.                                                                                                                                                                         |
| `logs NAME [-n N]`                                                                                                                            | Detect the OpenBot systemd unit(s) with `systemctl list-units --all \| grep -i openbot` and show the last `N` lines (default 100) via `sudo journalctl -u ... --no-pager`.                                                                     |
| `destroy NAME [-y]`                                                                                                                           | Confirm unless `-y`, then `boxd machine remove NAME -y --json`.                                                                                                                                                                                |

### What `create` does, step by step

1. **Create the machine** – `boxd machine new NAME --vcpu V --memory M --label app=openbot [--delete-after DUR] --json`.
   - `--size 2x8` (default) → `--vcpu 2 --memory 8G`; `--size 4x16` → `--vcpu 4 --memory 16G`.
   - With `--from-snapshot SNAP`, `--vcpu`/`--memory` are omitted because snapshot restores keep the snapshot's size (and `--size` is rejected up front for that case).
2. **Wait for `running`** – polls `boxd machine get NAME --json` every 2 s (180 s timeout) until `"status": "running"`.
3. **`--always-on`** – `boxd machine config set NAME auto-suspend.timeout 0 --json` and `boxd machine config set NAME auto-hibernate.timeout 0 --json`.
4. **Probe for OpenBot** – `boxd machine exec NAME -- 'command -v openbot >/dev/null 2>&1 && echo yes || echo no'`.
5. **Checkpoint `pre-openbot`** – `boxd machine checkpoint save NAME pre-openbot --json`, skipped when the image already has OpenBot and no claim was passed.
6. **Install** – the documented OpenBot one-liner, with its input streamed through `boxd machine exec`'s stdin:
   - no claim: `curl -fsSL <installer> | boxd machine exec NAME -- 'sudo bash -s'`
   - with a claim: `{ printf 'OPENBOT_CLAIM=%s\n' "$claim"; curl -fsSL <installer>; } | boxd machine exec NAME -- 'sudo bash -s -- --name NAME'` (see claim handling below).
7. **Verify** – `boxd machine exec NAME -- 'sudo openbot status'`. If the install or verification fails, the script leaves the machine and its `pre-openbot` checkpoint in place and prints the log, rollback and destroy commands.
8. **Checkpoint `openbot-installed`** – the known-good restore point for this machine.
9. **Print next steps** – SSH and login instructions when unsigned-in, or confirmation that the claim signed it in; a cost note for `--always-on` (or how idle sleep behaves without it); the `--delete-after` deadline when set.

If the machine was created from a snapshot that already contains `openbot` and no claim was given, steps 5–6 are skipped (only the verification and the `openbot-installed` checkpoint run). If a claim _is_ given on such a snapshot, the installer is run again on purpose: OpenBot's installer supports re-running to upgrade and its job with a claim is to redeem the claim, so that is how a pre-baked unsigned-in template gets signed in.

### Claim handling

- The claim is read from `--claim-file PATH` (first line, trimmed) or `--claim-env VAR` (existing environment variable; the variable name itself is validated). Supplying both is an error.
- It is validated to be a single token of `[A-Za-z0-9_-]` (the format OpenBot's account service issues). Error messages never include the value.
- The script never passes the claim as an argument to `boxd` or to anything inside the VM, never puts it in an environment variable of a child process, and never echoes it. `printf` is a shell builtin, and the claim is written to the pipe that becomes `sudo bash -s`'s stdin ahead of the installer script — exactly the pattern OpenBot documents. That keeps it out of `ps`, sudo's `COMMAND=`/`ENV=` log lines, and the VM's command line.
- `--dry-run` prints `OPENBOT_CLAIM=<redacted>` in the preview and still checks that the claim source exists and is non-empty.

## boxd features it leans on

- **microVM with systemd** – OpenBot's installer refuses machines without systemd and an apt-based Ubuntu/Debian (tested on Ubuntu 24.04). A boxd machine is a full Ubuntu VM, not a container, so the installer runs unmodified. 2 vCPU / 8 GiB is the default because OpenBot's memory guard allows up to 8 simultaneous turns up to 10 GiB of memory; 4x16 is there for heavier use.
- **`machine exec` with stdin and exit codes** – long installs stream output live; a failing installer or probe returns a non-zero exit code that stops the script (`set -euo pipefail`). Stdin forwarding is what lets the claim travel without ever being an argument.
- **Checkpoints** – `pre-openbot` is a memory+disk save point before the installer touches the VM; `openbot-installed` is a known-good state after verification. They are per-machine and restorable in place:

  ```sh
  boxd machine checkpoint restore my-openbot pre-openbot -y
  ```

  Restoring reboots the machine into that state, so work done after the checkpoint is lost. Use `boxd machine checkpoint save NAME before-something` before manual changes too. A machine holds up to 10 checkpoints.
- **Snapshots as templates** – `bake` saves memory+disk as a named snapshot; `create --from-snapshot` boots a new machine from it in about the same time as a fresh boot, keeping the snapshot's size and inheriting its labels (`app=openbot` is merged on top). Re-saving a snapshot name creates a new version; `SNAP@VERSION` selects an older kept version. Snapshots are fenced to the org that created them.
- **Hibernate / auto-suspend and `--always-on`** – boxd can suspend or hibernate an idle machine based on network traffic. A hibernated machine wakes only on a new connection through boxd (HTTPS, SSH, or `machine exec`), not on a raw exposed port and not because of its own cron jobs. OpenBot is driven outbound (it polls its account/relay and runs agents), so whether the default idle timers suit you depends on your traffic; `--always-on` removes the guesswork by setting `auto-suspend.timeout` and `auto-hibernate.timeout` to `0`. The trade-off is cost: the VM stays billed for as long as it exists, with none of the savings idle hibernation would give you. If you leave the defaults on, check the machine's sleep settings with `boxd-openbot status NAME` and disable them yourself if OpenBot must always be awake (boxd's `idle.ignore-outbound` setting is also relevant when outbound polling keeps a machine awake).
- **Labels** – every created machine gets `app=openbot`; `list` is just `boxd machine list --label app=openbot --json`. Forks and snapshot restores inherit labels, and the label is passed again so templates made outside this tool still get tagged. Machines created before labeling can be tagged with `boxd machine label set NAME app openbot`.
- **Delete-after** – `--delete-after DUR` (for example `3600`, `90m`, `2h`, `7d`, or a UTC cron expression like `"0 18 * * *"`) is passed to `boxd machine new`. It is wall-clock based, fires even while the machine sleeps, and is irreversible — useful for interviews, demos and temporary servers. The machine's plain wall-clock deadline can be inspected in `status`/`list` (`delete_after`/`ttl`).
- **`--json` and explicit arguments** – every boxd call names the machine, values and flags explicitly, and parsing commands (`new`, `get`, `list`, `config set`, `checkpoint save`, `snapshots save`, `remove`) pass `--json`, so nothing blocks on a prompt outside a TTY. The only interactive prompt in the tool is `destroy`'s own confirmation, and that is skipped with `-y` and refused outright when stdin is not a terminal.

## Claim vs email sign-in

OpenBot supports two ways to sign a self-hosted server in. `create` supports both; pick based on whether you have a terminal and where the server name/account should land.

|                 | One-time claim (`--claim-file` / `--claim-env`)                                                                                     | Email code (`sudo openbot login`)                                                        |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Where it starts | OpenBot desktop app: Add server → Other options → New server on another computer                                                    | Interactive shell on the VM (`ssh NAME.boxd`)                                            |
| Needs a TTY     | No                                                                                                                                  | Yes — `openbot login` refuses without a terminal                                         |
| Lifetime        | Single use, expires after 15 minutes; the account service rate-limits claims (20 per 15 minutes)                                    | Code emailed per sign-in attempt                                                         |
| Result          | Installer redeems the claim, waits until the server is online, exits 0 only when connected; `create` then verifies `openbot status` | You enter email + code; the server appears in the account's server list                  |
| Good for        | Automation, CI, agents, one-command provisioning, pre-baked templates that get claimed on boot                                      | Humans provisioning their own server interactively                                       |
| Script behavior | Installs, signs in, prints confirmation and next commands                                                                           | Installs without signing in, prints `ssh NAME.boxd` and the `sudo openbot login` command |

Notes that apply to both:

- `create` never asks for an email or code. Without a claim it stops at an installed, unsigned-in server and prints the two commands for you to run over SSH.
- **Server name**: OpenBot server names are 6–32 characters. With a claim, `create` passes `--name NAME` only when the boxd machine name fits that rule; otherwise the server gets OpenBot's default name `OpenBot` (the output tells you to rename it with `sudo openbot name <name>`). Without a claim, the login hint includes `--name NAME` under the same rule.
- An expired or reused claim fails with `server_claim_invalid`; make a new one in the app. The installer refuses a claim on a server that is already signed in — run `sudo openbot logout` on it first, or use an unsigned-in snapshot.

## Security notes

- **Agents run with full access.** OpenBot's agents run as the OpenBot service user with access to the VM's files, OpenBot's database and keyring, browser sessions, and anything else on that machine. A prompt-injected or misbehaving agent effectively controls the VM. Keep **one VM per OpenBot server** (and per person/account/trust boundary); do not co-locate unrelated workloads or multiple OpenBot accounts on one machine.
- **Checkpoint before changes.** `create` checkpoints `pre-openbot` before installing and `openbot-installed` after verifying. Before manual changes (upgrades, experiments, new integrations), take another checkpoint (`boxd machine checkpoint save NAME before-x`) and restore with `boxd machine checkpoint restore NAME before-x -y` if it goes wrong. A checkpoint is not a backup against machine deletion — use `bake`/snapshots for templates.
- **Snapshots copy identity.** A boxd snapshot holds memory and disk. If the server is signed in, the snapshot contains its OpenBot session, account data, provider credentials, agent workspaces and files — every machine created from it starts with the same identity. `bake` checks `sudo openbot status` and warns loudly if an account is signed in. Prefer baking a freshly installed, never-signed-in server; if you need to clean a signed-in machine first, run `sudo openbot logout` (remember that OpenBot's uninstall keeps its data directories, so a fresh machine is cleaner than a heavily used one).
- **Why `--isolated` is not usable here.** boxd's `--isolated` sandbox makes a machine reachable only via a shared network and is meant for code you do not trust. OpenBot needs outbound network access for its relay/account connection and provider APIs, and you need SSH/`machine exec` to manage and sign in to it, so `boxd-openbot` deliberately does not create isolated machines. Treat the VM as an internet-connected endpoint: per boxd's model, processes inside a non-isolated machine may also have boxd access from inside the VM, so keep API keys and org scope tight (use scoped keys and short-lived `boxd machine token`s rather than an account-wide credential) and do not put unrelated secrets in the same org.
- **Consider egress allowlists.** boxd machines show `egress` in `boxd machine get` (unrestricted by default). Where your boxd deployment lets you set an egress allowlist, restrict the VM to what OpenBot actually needs: OpenBot's account/relay endpoints, the model and tool providers you configure, GitHub (the installer downloads the latest release from GitHub releases) and Ubuntu/Debian package mirrors for installs and updates. That limits what a compromised agent or installed tool can exfiltrate to.
- **Claim hygiene.** The claim is a short-lived bearer credential. Pass it via `--claim-file` (mode `600`) or an already-exported environment variable, never on the command line or in shell history. `boxd-openbot` validates it, passes it only on stdin to the installer, and never echoes it. Avoid running the script with `bash -x`.
- **Destroy irreversibly.** `destroy` removes the machine and its disk; checkpoints live on the machine and go with it. Snapshots are separate and survive. `destroy` requires confirmation on a terminal, or `-y` in scripts, and refuses to prompt when stdin is not a terminal.
- **No inbound port is opened.** OpenBot's self-hosted server publishes no port; the boxd machine's default HTTPS proxy is untouched. Management is over SSH and `boxd machine exec`.

## Licensing note

OpenBot is licensed under the **PolyForm Noncommercial License 1.0.0** (see the `LICENSE` file in the OpenBot repository). This tool contains none of OpenBot's code and does not redistribute it: it only fetches and runs OpenBot's public installer (`scripts/install-server.sh` from the OpenBot repository) inside the VM you create, and instructs you to run the installed `openbot` CLI for status, login and related commands. Your use of OpenBot itself is governed by OpenBot's license and terms — including its noncommercial limitation — and this wrapper does not change that. `boxd-openbot` is not affiliated with or endorsed by OpenBot or boxd.

## Development / verification

`boxd-openbot` is a single bash script written for bash 3.2+ (`set -euo pipefail`), verified with `bash -n`, `shellcheck`, `--help`, `--dry-run` scenarios, and read-only `boxd` calls (`machine list`, `machine get`). It has not been run end-to-end against a live VM during development, so no machines, snapshots, checkpoints or keys were created during testing.
