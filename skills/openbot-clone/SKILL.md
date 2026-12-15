---
name: openbot-clone
description: Clone the OpenBot server an agent is running on into a new, separately registered OpenBot server on boxd, with all agents, chats and files copied. Use when the user says "clone this server", "copy my agents to a new server", "fork this OpenBot server", or asks for a second OpenBot server with the same agents.
---

# openbot-clone

Clone this OpenBot server (agents, chats and files included) into a new, separately registered OpenBot server using the `boxd-openbot` CLI.

> **If `hostname` is not the original machine name** (the name you noted before the fork), you are the agent in the copy: **stop and do nothing.** Do not continue this task, do not report, do not run commands.

## What happens

The user first runs `boxd-openbot enable-clone <this machine>` (or creates the machine with `boxd-openbot create <name> --with-clone`), which installs the CLI and this skill for user `openbot` and writes the OpenBot service drop-in for the `OPENBOT_BOXD_API_KEY` secret placeholder and boxd's egress CA. `boxd-openbot fork --reidentify` briefly limits this machine's internet access to boxd only (~1 second; your own model connection may blip), live-forks the VM, then restores this machine. The copy is wiped of its OpenBot identity offline and signed in with a new claim. On the copy, the CLI restores internet, restarts OpenBot and waits until `openbot status` shows signed out and unconfigured for 3 stable polls before sending the claim, then verifies both servers. The live fork also copies the running agent turn and CLI process into the copy; the CLI detects that and exits there, and the copy's OpenBot is restarted and signed in as the new server. The copy has copies of all agents, chats and files.

If the copy never becomes ready for a claim or the claim login fails, the copy is **kept** with its old identity removed and only the sign-in missing. Do not fork again and do not destroy it: check its state and finish with `boxd-openbot signin NEW --claim-file …` using ONE new claim.

## Workflow

0. **Check the clone setup first.** Run `$HOME/.local/bin/boxd-openbot doctor` (that is `~/.local/bin/boxd-openbot doctor`). If `boxd-openbot` itself is missing, stop and tell the user to run `boxd-openbot enable-clone <this machine>` from their computer (the machine name is `hostname`). If any doctor check fails, **STOP before calling `create_server_install_command`**: do not ask for a claim that cannot be used, and tell the user exactly what is missing and the fix lines doctor printed. Only continue when every check passes.
1. **Confirm the new server name.** If the user did not give one, ask. `NEW` must be 6–32 characters of letters, digits, `.`, `_`, `-`, start and end with a letter or digit.
2. **Do not install anything by hand.** The CLI, the skill and the OpenBot service drop-in are installed for user `openbot` by `boxd-openbot enable-clone <this machine>` (or `boxd-openbot create <name> --with-clone`) from the user's computer. If doctor reports the CLI or skill missing, point the user to that command and stop; never ask for a claim until doctor passes.
3. **Check the machine limit, name and any existing copy.** Note the original machine name with `hostname`. Run `boxd machine list`. If the org is at its machine limit (2 machines without a payment method), stop and tell the user clearly that there is no room for another server. Never touch other machines.
   - If `NEW` already exists in the list, **always run `boxd-openbot status NEW` first** before asking for another claim.
   - If `NEW` is the unfinished copy (its OpenBot is signed out/unconfigured, or loading/error, and the earlier fork output said its old identity was removed and only the sign-in is missing), **never fork again**: go to step 6 (sign-in recovery) and get ONE new claim with `create_server_install_command` for `NEW`.
   - If `NEW` is some other existing machine, stop and ask for another name.
4. **Get a claim.** Call the OpenBot tool `create_server_install_command` with `NEW` as the server name. The server owner approves it with one click, and the tool returns an install command containing `OPENBOT_CLAIM=<claim>`. **Never show that command in chat.**
5. **Store only the claim in a private file and fork in the background.** Extract only the claim value: the text after `OPENBOT_CLAIM=` up to the next whitespace, `;` or quote. Write it with `umask 077` to a temp file under `~/.cache/openbot-clone/`, never echo it, and never pass it as a command argument. Do it in one shell invocation with a heredoc. Run the fork command **in the background** with its output in a log file under `~/.cache/openbot-clone/`, and keep a `trap` in the background job so the temp claim file is deleted when the job finishes; a fork run takes 1–3 minutes and OpenBot tool calls can time out. Keep the heredoc lines unindented; replace `NEW` with the confirmed name. Add `--delete-after DUR` only if the user asked for the copy to expire.

```bash
sh <<'EOF'
set -eu
umask 077
mkdir -p "$HOME/.cache/openbot-clone"
log="$HOME/.cache/openbot-clone/fork-NEW.log"
rm -f "$log" "$log.exit"
claim_file=$(mktemp "$HOME/.cache/openbot-clone/claim.XXXXXX")
cleanup() { rm -f "$claim_file"; }
trap cleanup EXIT INT TERM
IFS= read -r claim <<'CLAIM'
<claim value>
CLAIM
printf '%s' "$claim" > "$claim_file"
source_name=$(hostname)
# The background job owns the temp claim file now and removes it when done.
trap - 0 2 15
nohup sh -c '
  claim_file=$1; log=$2; source_name=$3; new_name=$4
  trap "rm -f \"$claim_file\"" 0 2 15
  "$HOME/.local/bin/boxd-openbot" fork "$source_name" "$new_name" --reidentify --claim-file "$claim_file" >"$log" 2>&1
  code=$?
  echo "$code" > "$log.exit"
  exit "$code"
' sh "$claim_file" "$log" "$source_name" NEW >/dev/null 2>&1 &
echo "fork started in the background; log: $log"
EOF
```

Then check the progress in later tool calls (wait about 20–30 seconds between checks instead of one long blocking call):

```bash
tail -n 40 "$HOME/.cache/openbot-clone/fork-NEW.log"
cat "$HOME/.cache/openbot-clone/fork-NEW.exit" 2>/dev/null || true
boxd-openbot status NEW
```

Do not run a second fork while one is running. Wait until the log shows the fork finished (or `fork-NEW.exit` exists) and check `boxd-openbot status NEW`. The fork log's claim is redacted; never echo the claim.

6. **Sign-in recovery (copy exists, only the sign-in is missing).** If the fork failed after creating the copy because OpenBot never became ready for a claim or the claim login was refused/expired, **never fork again**. The copy exists with its old identity removed; only the sign-in is missing. Always run `boxd-openbot status NEW` and inspect the log before asking for another claim. If `NEW` is still not signed in, call `create_server_install_command` with `NEW` for ONE new claim (the previous claim was one-time), store it in a `umask 077` temp file under `~/.cache/openbot-clone/` with a `trap` delete and never echo it or pass it as an argument, then run `boxd-openbot signin NEW --claim-file …` (run it in the background with a log under `~/.cache/openbot-clone/` too, since it waits until OpenBot is ready for the claim):

```bash
sh <<'EOF'
set -eu
umask 077
mkdir -p "$HOME/.cache/openbot-clone"
log="$HOME/.cache/openbot-clone/signin-NEW.log"
rm -f "$log" "$log.exit"
claim_file=$(mktemp "$HOME/.cache/openbot-clone/claim.XXXXXX")
cleanup() { rm -f "$claim_file"; }
trap cleanup EXIT INT TERM
IFS= read -r claim <<'CLAIM'
<claim value>
CLAIM
printf '%s' "$claim" > "$claim_file"
trap - 0 2 15
nohup sh -c '
  claim_file=$1; log=$2; new_name=$3
  trap "rm -f \"$claim_file\"" 0 2 15
  "$HOME/.local/bin/boxd-openbot" signin "$new_name" --claim-file "$claim_file" >"$log" 2>&1
  code=$?
  echo "$code" > "$log.exit"
  exit "$code"
' sh "$claim_file" "$log" NEW >/dev/null 2>&1 &
echo "signin started in the background; log: $log"
EOF
```

Check the log and `boxd-openbot status NEW` until it finishes. If `boxd-openbot status NEW` already shows signed in, stop and do not ask for another claim. If it still is not signed in after a failed claim, check its state and log again before requesting another claim.

7. **Report the result.** On success, tell the user `NEW` is online in the OpenBot app with copies of the agents, chats and files, and that this source server stayed online. Also tell the user that the Claude/Codex provider logins may need to be connected again on the new server (in the app's provider settings for `NEW`). On failure, report what failed, the state of `NEW` from `boxd-openbot status NEW`, the log path, and the destroy command if the copy exists.

## Safety

- Never run a fork twice in parallel.
- Never fork again when the copy `NEW` already exists and only its sign-in is missing; finish with `boxd-openbot signin NEW` and one new claim.
- Always check `boxd-openbot status NEW` before asking for another claim, and never ask for a claim when `NEW` is already signed in.
- If the fork fails before creating the copy, report the failure and do not touch any other machine. If the copy exists and cannot be used, `boxd-openbot destroy NEW -y` removes it, but never destroy it just because the sign-in is missing.
- Never modify or destroy any machine other than the new copy.
- Keep the claim handling rules: `umask 077` temp file under `~/.cache/openbot-clone/`, a `trap` that deletes it, never echo, log, print or pass the claim or the returned install command as an argument.
