---
name: openbot-clone
description: Clone the OpenBot server an agent is running on into a new, separately registered OpenBot server on boxd, with all agents, chats and files copied. Use when the user says "clone this server", "copy my agents to a new server", "fork this OpenBot server", or asks for a second OpenBot server with the same agents.
---

# openbot-clone

Clone this OpenBot server (agents, chats and files included) into a new, separately registered OpenBot server using the `boxd-openbot` CLI.

> **If `hostname` is not the original machine name** (the name you noted before the fork), you are the agent in the copy: **stop and do nothing.** Do not continue this task, do not report, do not run commands.

## What happens

`boxd-openbot fork` briefly limits this machine's internet access to boxd only (~1 second; your own model connection may blip), live-forks the VM, then restores this machine. The copy is wiped of its OpenBot identity offline and signed in with a new claim. The live fork also copies the running agent turn and CLI process into the copy; the CLI detects that and exits there, and the copy's OpenBot is restarted and signed in as the new server. The copy has copies of all agents, chats and files.

## Workflow

1. **Confirm the new server name.** If the user did not give one, ask. `NEW` must be 6–32 characters of letters, digits, `.`, `_`, `-`, start and end with a letter or digit.
2. **Install the CLI** if `~/.local/bin/boxd-openbot` is missing. npm may warn that it skipped the install script of `protobufjs`; that is harmless.

```bash
npm install -g --prefix ~/.local https://github.com/vkieling/boxd-openbot/archive/refs/heads/main.tar.gz
```

3. **Check the machine limit and name.** Note the original machine name with `hostname`. Run `boxd machine list`. If the org is at its machine limit (2 machines without a payment method), stop and tell the user clearly that there is no room for another server. If `NEW` already exists in the list, stop and ask for another name. Never touch other machines.

4. **Get a claim.** Call the OpenBot tool `create_server_install_command` with `NEW` as the server name. The server owner approves it with one click, and the tool returns an install command containing `OPENBOT_CLAIM=<claim>`. **Never show that command in chat.**

5. **Store only the claim in a private file and fork.** Extract only the claim value: the text after `OPENBOT_CLAIM=` up to the next whitespace, `;` or quote. Write it with `umask 077` to a temp file under `~/.cache/openbot-clone/`, never echo it, and never pass it as a command argument. Do it in one shell invocation with a heredoc, and run the fork in the same invocation so a `trap` deletes the file in all cases. Keep the heredoc lines unindented; replace `NEW` with the confirmed name. Add `--delete-after DUR` only if the user asked for the copy to expire.

```bash
sh <<'EOF'
set -eu
umask 077
mkdir -p "$HOME/.cache/openbot-clone"
claim_file=$(mktemp "$HOME/.cache/openbot-clone/claim.XXXXXX")
trap 'rm -f "$claim_file"' EXIT INT TERM
IFS= read -r claim <<'CLAIM'
<claim value>
CLAIM
printf '%s' "$claim" > "$claim_file"
~/.local/bin/boxd-openbot fork "$(hostname)" NEW --reidentify --claim-file "$claim_file"
EOF
```

The claim works once for 15 minutes. If it expired or the fork failed before the copy was signed in, make a new command.

6. **Report the result.**

## Safety

- Never run a fork twice in parallel.
- If the fork fails after the copy was created, report the copy's name `NEW` and that `boxd-openbot destroy NEW -y` removes it.
- Never modify or destroy any machine other than the new copy.
- Never echo, log, print or pass as an argument the claim or the returned install command.

## Report

On success, tell the user `NEW` is online in the OpenBot app with copies of the agents (and chats and files), and that this server stayed online. On failure, report what failed, the state of `NEW`, and the destroy command if the copy exists.
