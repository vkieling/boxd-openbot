# Security

Please don't report security problems in public issues.

Report them privately through
[GitHub's vulnerability reporting](https://github.com/vkieling/boxd-openbot/security/advisories/new).
Include what you found, how to reproduce it, and the version of `boxd-openbot`
you use. We'll confirm we received it and keep you posted while we fix it.

## What reaches the machine

`boxd-openbot` creates a boxd machine and installs OpenBot in it. After that,
the machine runs whatever OpenBot's agents run. Treat everything in the machine
as controlled by those agents.

- **Your boxd API key stays on your computer.** The CLI talks to boxd from
  your machine; the key is not sent to the VM.
- **The claim goes to the machine once, on stdin.** With `--claim-file` or
  `--claim-env`, the CLI reads the one-time OpenBot claim on your computer and
  sends it once on the exec connection's stdin as `OPENBOT_CLAIM=<claim>`. In
  the machine, the remote command reads that first line and puts it ahead of
  OpenBot's installer on `sudo bash -s`'s stdin, the way OpenBot documents it.
  The claim is not put in an argument or an environment variable of anything
  inside the VM, and it is not printed. `--dry-run` shows it as `<redacted>`,
  installer and status output is redacted for it before the CLI prints it,
  and error messages never include the value. Inside the machine the claim is
  readable by the installer and by anything running as root or as the
  `openbot` user at that moment. A claim works once and expires after 15
  minutes. Keep the file at mode `600`, or export the variable in your shell;
  never type the claim into argv or shell history (there is no `--claim`
  option for that reason). Avoid `bash -x` while running `create`.
- **OpenBot's installer runs inside the VM.** `create` runs
  `curl -fsSL https://raw.githubusercontent.com/nightly-labs/openbot/main/scripts/install-server.sh | sudo bash -s`
  in the machine over exec. This tool does not pin or review that script;
  `main` at the moment you run `create` is what executes as root in your VM.
  The installer then downloads and installs OpenBot from the network.
- **OpenBot agents run with full access.** They run as the `openbot` user with
  access to the VM's files, OpenBot's data and keyring, browser sessions, the
  virtual display, and any credentials you configure for model and tool
  providers. A prompt-injected or misbehaving agent effectively controls the
  VM. Keep **one VM per OpenBot server**, and per account and trust boundary.
  Do not co-locate unrelated workloads or several OpenBot accounts on one
  machine.
- **Checkpoint before changes.** `create` saves a `pre-openbot` checkpoint
  before running the installer and `openbot-installed` after verifying it
  (unless you pass `--no-checkpoint`; on a snapshot that already has OpenBot
  and no claim, only `openbot-installed` is saved). Before manual changes
  (upgrades, experiments, new integrations), save another checkpoint with
  `boxd machine checkpoint save NAME before-x` and restore it with
  `boxd machine checkpoint restore NAME before-x -y` if something goes wrong.
  Restoring reboots the machine into that state; work done after the
  checkpoint is lost. A checkpoint lives on the machine and is not a backup
  against deletion, so use `bake` or snapshots for templates.
- **Destroying is final.** `destroy` deletes the machine, its disk and its
  checkpoints. `--delete-after` makes boxd do the same on a wall-clock timer,
  even while the machine is hibernated. Snapshots are separate and survive.
  `destroy` asks on a terminal unless `-y` is given, and refuses to prompt
  when stdin is not a terminal.

## Forks, snapshots and `bake` copy server identity

A boxd fork, snapshot or baked template holds the machine's memory and disk. If
the server is signed in, that includes its OpenBot session, account data,
provider credentials, agent workspaces and files. Every machine made from it
starts with the same identity.

- **`fork` makes a second machine with the same OpenBot server identity.**
  `fork` prints this warning every time, whether or not the source is signed
  in. Do not run a fork against the same OpenBot account at the same time as
  the original. Fork a server that is not signed in, or run
  `sudo openbot logout` in the fork (over `ssh NEW.boxd`) before you sign it
  in separately. OpenBot refuses a claim on a server that is already signed
  in.
- **`bake` warns when the server is signed in.** Prefer baking a freshly
  installed, never-signed-in server. `create --from-snapshot` from a baked
  template plus `--claim-file` or `--claim-env` re-runs the installer to
  redeem a new claim for each new server.
- If you need to clean a signed-in machine first, run `sudo openbot logout` in
  it. OpenBot's uninstall keeps its data directories, so a fresh machine is
  cleaner than a heavily used one.

## Proxy, ports and bot protection

OpenBot's self-hosted server does not publish an inbound port. It connects
outbound to OpenBot's account and relay service. You manage it over SSH
(`ssh NAME.boxd`) or `boxd machine exec`.

Every boxd machine also has a public HTTPS URL that boxd provides
(`https://NAME.boxd.sh`). `boxd-openbot` does not add ports or routes, does not
change boxd's proxy settings, and does not configure bot protection. Treat
that URL as public to anyone with the link: do not put anything secret on it,
and do not rely on bot protection at the proxy to guard what runs on the
machine. OpenBot itself is managed over SSH (`ssh NAME.boxd`) and over its
outbound connection to OpenBot's account and relay service.

`boxd-openbot` does not request isolated machines: OpenBot needs outbound
network access for its relay and provider APIs, and you need SSH or exec access
to manage it. Treat the VM as an internet-connected endpoint. Use a scoped,
short-lived boxd API key where you can, and do not keep unrelated secrets in
the same boxd org. If your boxd org supports egress allowlists, restrict the
machine to what OpenBot needs: its account and relay endpoints, the model and
tool providers you configure, GitHub (the installer downloads OpenBot from
GitHub releases), and Ubuntu package mirrors for updates.

## Supported versions

Fixes go into the latest release.

## Scope

This repo holds the `boxd-openbot` package, its examples and the legacy bash
prototype. Problems in boxd itself belong with boxd; problems in OpenBot
belong at [nightly-labs/openbot](https://github.com/nightly-labs/openbot).
