#!/usr/bin/env bash
# boxd-openbot — provision OpenBot (https://github.com/nightly-labs/openbot) servers
# on boxd (https://boxd.sh) cloud VMs with one command.
#
# Works with bash 3.2+ and needs only bash, awk, sed, grep, curl and the boxd CLI.
# All boxd calls pass every argument explicitly and use --json where the command
# supports it, so nothing ever waits on an interactive prompt.
set -euo pipefail

INSTALLER_URL="https://raw.githubusercontent.com/nightly-labs/openbot/main/scripts/install-server.sh"
OPENBOT_LABEL="app=openbot"
DEFAULT_LOG_LINES=100
POLL_SECONDS=2
BOOT_TIMEOUT_SECONDS=180

DRY_RUN=0

# Resolve the boxd CLI: $BOXD, then PATH, then ~/.local/bin/boxd.
BOXD="${BOXD:-}"
if [ -z "$BOXD" ]; then
  if command -v boxd >/dev/null 2>&1; then
    BOXD="boxd"
  elif [ -x "$HOME/.local/bin/boxd" ]; then
    BOXD="$HOME/.local/bin/boxd"
  else
    BOXD="boxd"
  fi
fi

# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------

die() {
  printf 'boxd-openbot: %s\n' "$*" >&2
  exit 1
}

info() {
  printf '%s\n' "$*"
}

step() {
  printf '\n==> %s\n' "$*"
}

warn() {
  printf 'boxd-openbot: warning: %s\n' "$*" >&2
}

dry() {
  printf '[dry-run] %s\n' "$*"
}

need_boxd() {
  command -v "$BOXD" >/dev/null 2>&1 ||
    die "boxd CLI not found (looked on PATH and in ~/.local/bin); install it from https://boxd.sh"
}

# Extract the first string value for KEY from pretty-printed or compact JSON on stdin.
json_str() {
  awk -v key="$1" '
    match($0, "\"" key "\"[[:space:]]*:[[:space:]]*\"[^\"]*\"") {
      s = substr($0, RSTART, RLENGTH)
      sub("^.*:[[:space:]]*\"", "", s)
      sub("\"$", "", s)
      print s
      exit
    }'
}

# Turn tab-separated rows on stdin into aligned columns.
format_table() {
  awk -F '\t' '
    {
      rows[NR] = $0
      if (NF > max) max = NF
      for (i = 1; i <= NF; i++) {
        if (length($i) > w[i]) w[i] = length($i)
      }
    }
    END {
      for (r = 1; r <= NR; r++) {
        n = split(rows[r], cell, "\t")
        out = ""
        for (i = 1; i <= max; i++) {
          v = (i <= n) ? cell[i] : ""
          pad = v
          while (length(pad) < w[i]) pad = pad " "
          out = out pad (i < max ? "  " : "")
        }
        sub(/[[:space:]]+$/, "", out)
        print out
      }
    }'
}

# Pull summary rows (name, status, size, url, ttl) out of `boxd machine list --json`.
list_rows() {
  awk '
    function clean(line) {
      sub(/^[^:]*:[[:space:]]*"/, "", line)
      sub(/",?[[:space:]]*$/, "", line)
      return line
    }
    function flush() {
      if (have) print name "\t" status "\t" size "\t" url "\t" ttl
    }
    # boxd pretty-prints each machine object with its fields indented 4 spaces;
    # matching that indentation keeps nested objects (e.g. labels) out of the table.
    /^    "name"[[:space:]]*:/ {
      flush()
      have = 1
      name = clean($0)
      status = ""
      size = ""
      url = ""
      ttl = ""
      next
    }
    /^    "status"[[:space:]]*:/ { if (have) status = clean($0) }
    /^    "size"[[:space:]]*:/   { if (have) size = clean($0) }
    /^    "url"[[:space:]]*:/    { if (have) url = clean($0) }
    /^    "ttl"[[:space:]]*:/    { if (have) ttl = clean($0) }
    END { flush() }
  '
}

validate_name() { # VALUE WHAT
  case $1 in
    '' | -* | *[!A-Za-z0-9._-]*)
      die "invalid $2 '$1' (use letters, digits, '.', '_' or '-', not starting with '-')"
      ;;
  esac
}

validate_snapshot_ref() { # VALUE
  case $1 in
    '' | -* | *[!A-Za-z0-9._@:-]*)
      die "invalid snapshot reference '$1' (use a snapshot name, name@version, or id)"
      ;;
  esac
}

validate_env_name() {
  case $1 in
    '' | [0-9]* | *[!A-Za-z0-9_]*)
      die "invalid environment variable name '$1' for --claim-env"
      ;;
  esac
}

# A claim is a single opaque token (the account service makes it from [A-Za-z0-9_-]).
validate_claim() {
  case $1 in
    *[!A-Za-z0-9_-]*) return 1 ;;
  esac
  return 0
}

# Read a claim from a file or an environment variable and print it to stdout.
# The value is never printed anywhere else, never passed in argv, and never logged.
load_claim() { # CLAIM_FILE CLAIM_ENV
  local file="$1"
  local var="$2"
  local claim=""

  if [ -n "$file" ]; then
    [ -e "$file" ] || die "claim file does not exist: $file"
    [ -f "$file" ] || die "claim file is not a regular file: $file"
    [ -r "$file" ] || die "claim file is not readable: $file"
    claim=$(awk 'NR == 1 { gsub(/^[[:space:]]+|[[:space:]]+$/, "", $0); print; exit }' "$file")
    [ -n "$claim" ] || die "claim file is empty: $file"
    validate_claim "$claim" || die "claim file $file does not contain a single valid claim token"
  elif [ -n "$var" ]; then
    validate_env_name "$var"
    [ -n "${!var:-}" ] || die "environment variable $var is not set or is empty"
    claim=$(printf '%s' "${!var}" | tr -d '\r\n')
    claim=$(printf '%s' "$claim" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
    [ -n "$claim" ] || die "environment variable $var is empty"
    validate_claim "$claim" || die "environment variable $var does not contain a single valid claim token"
  fi

  printf '%s' "$claim"
}

# Print NAME when it is usable as an OpenBot server name (6-32 characters,
# starts and ends alphanumeric, only letters, digits, '.', '_', '-').
# OpenBot refuses anything else on --name; callers fall back to its default name.
openbot_name_for() {
  local name="$1"
  if [ "${#name}" -lt 6 ] || [ "${#name}" -gt 32 ]; then
    return 0
  fi
  case $name in
    [!A-Za-z0-9]* | *[!A-Za-z0-9._-]* | *[!A-Za-z0-9]) return 0 ;;
  esac
  printf '%s' "$name"
}

# ---------------------------------------------------------------------------
# boxd + OpenBot operations
# ---------------------------------------------------------------------------

wait_for_running() { # NAME
  local name="$1"
  local deadline json status
  deadline=$(($(date +%s) + BOOT_TIMEOUT_SECONDS))

  printf 'Waiting for %s to be running' "$name"
  while :; do
    if ! json=$("$BOXD" machine get "$name" --json); then
      printf '\n'
      die "could not query machine $name (boxd machine get $name --json failed)"
    fi
    status=$(printf '%s\n' "$json" | json_str status)
    case $status in
      running)
        printf '\n'
        return 0
        ;;
      failed | destroyed | destroying)
        printf '\n'
        die "machine $name entered state '$status'"
        ;;
    esac
    if [ "$(date +%s)" -ge "$deadline" ]; then
      printf '\n'
      die "timed out after ${BOOT_TIMEOUT_SECONDS}s waiting for $name to be running (last status: ${status:-unknown})"
    fi
    printf '.'
    sleep "$POLL_SECONDS"
  done
}

remote_probe_openbot() {
  printf '%s' 'command -v openbot >/dev/null 2>&1 && echo yes || echo no'
}

# Install (or reinstall/upgrade) OpenBot inside the VM and, if CLAIM is non-empty,
# redeem that one-time claim so the server signs in without a TTY.
#
# The claim travels on stdin, ahead of the installer script, exactly as the
# OpenBot desktop app instructs: `{ echo OPENBOT_CLAIM=...; curl ...; } | sudo bash -s`.
# That keeps it out of argv, `ps`, sudo's COMMAND=/ENV= log lines and shell history.
install_openbot() { # NAME CLAIM SERVER_NAME
  local name="$1"
  local claim="$2"
  local server_name="$3"
  local remote_cmd="sudo bash -s"

  # The installer only accepts --name together with a claim.
  if [ -n "$claim" ] && [ -n "$server_name" ]; then
    remote_cmd="$remote_cmd -- --name $server_name"
  fi

  if [ -n "$claim" ]; then
    { printf 'OPENBOT_CLAIM=%s\n' "$claim"; curl -fsSL "$INSTALLER_URL"; } |
      "$BOXD" machine exec "$name" -- "$remote_cmd"
  else
    curl -fsSL "$INSTALLER_URL" |
      "$BOXD" machine exec "$name" -- "$remote_cmd"
  fi
}

dry_install_preview() { # NAME SERVER_NAME HAS_CLAIM
  local name="$1"
  local server_name="$2"
  local has_claim="$3"
  local remote_cmd="sudo bash -s"

  if [ "$has_claim" -eq 1 ] && [ -n "$server_name" ]; then
    remote_cmd="$remote_cmd -- --name $server_name"
  fi

  if [ "$has_claim" -eq 1 ]; then
    dry "{ printf 'OPENBOT_CLAIM=<redacted>\\n'; curl -fsSL $INSTALLER_URL; } | boxd machine exec $name -- '$remote_cmd'"
  else
    dry "curl -fsSL $INSTALLER_URL | boxd machine exec $name -- '$remote_cmd'"
  fi
}

print_next_steps() { # NAME HAS_CLAIM ALWAYS_ON DELETE_AFTER OPENBOT_NAME MODE
  local name="$1"
  local has_claim="$2"
  local always_on="$3"
  local delete_after="$4"
  local ob_name="$5"
  local mode="$6"
  local ssh_target="$name.boxd"

  printf '\n'
  if [ "$mode" = "dry-run" ]; then
    info "After a real run:"
  fi
  if [ "$has_claim" -eq 1 ]; then
    info "OpenBot is installed and signed in with the claim on $name."
    if [ -n "$ob_name" ]; then
      info "It should appear in the OpenBot desktop app's server list as '$ob_name'."
    else
      info "It should appear in the OpenBot desktop app's server list as 'OpenBot'."
    fi
    info "Check on the VM:  ssh $ssh_target   (then: sudo openbot status)"
  else
    if [ "$mode" = "dry-run" ]; then
      info "OpenBot will be installed on $name, not signed in yet."
    else
      info "OpenBot is installed on $name but not signed in yet."
    fi
    info "Sign in:"
    info "  1. ssh $ssh_target"
    if [ -n "$ob_name" ]; then
      info "  2. sudo openbot login --name $ob_name"
    else
      info "  2. sudo openbot login"
      info "     (server name defaults to \"OpenBot\" because '$name' is not a 6-32 character"
      info "      OpenBot server name; rename later with: sudo openbot name <name>)"
    fi
    info "  Sign-in emails a one-time code, so it needs an interactive terminal."
    info "  No terminal? Create a one-time claim in the OpenBot desktop app"
    info "  (Add server -> Other options -> New server on another computer) and pass it"
    info "  next time with --claim-file PATH or --claim-env VAR."
  fi

  info ""
  info "Useful commands:"
  info "  boxd-openbot status $name"
  info "  boxd-openbot logs $name"
  info "  boxd-openbot bake $name <snap>    # save a reusable snapshot template"
  info "  boxd-openbot destroy $name"
  info ""

  if [ "$always_on" -eq 1 ]; then
    info "Always-on: auto-suspend and auto-hibernate are both disabled (0), so $name never"
    info "sleeps. Cost trade-off: the VM bills for as long as it exists, with none of the"
    info "idle-hibernation savings boxd would otherwise give you. Destroy it when done."
  else
    info "Idle sleep is at the boxd defaults. boxd may suspend or hibernate $name when it"
    info "sees no network traffic, and a hibernated machine wakes only on a new boxd / HTTPS"
    info "/ SSH connection, not on its own outbound traffic. Use --always-on (or set"
    info "'auto-suspend.timeout' and 'auto-hibernate.timeout' to 0 with boxd machine config"
    info "set) if OpenBot must stay reachable."
  fi

  if [ -n "$delete_after" ]; then
    info ""
    info "Delete-after: boxd will destroy $name at '$delete_after' (wall clock)."
  fi

  if [ "$mode" = "dry-run" ]; then
    info ""
    info "(dry-run: none of the commands above were executed)"
  fi
}

# ---------------------------------------------------------------------------
# Help
# ---------------------------------------------------------------------------

usage() {
  cat <<'EOF'
boxd-openbot — one-command OpenBot servers on boxd cloud VMs

Usage:
  boxd-openbot [--dry-run] <command> [arguments] [--dry-run]
  boxd-openbot --help
  boxd-openbot <command> --help

Commands:
  create NAME [options]   Create a boxd machine, install OpenBot, checkpoint, print next steps
  bake NAME SNAP          Save an installed (ideally not signed-in) server as a reusable snapshot
  status NAME             Show the boxd machine status and `sudo openbot status`
  list                    List machines labeled app=openbot
  logs NAME [-n N]        Show the last N lines (default 100) of the OpenBot systemd unit(s)
  destroy NAME [-y]       Destroy a machine (asks for confirmation unless -y)

Global options:
  --dry-run               Print the boxd commands instead of running them
  -h, --help              Show this help

create options:
  --size 2x8|4x16         VM size: 2x8 = 2 vCPU / 8 GiB (default), 4x16 = 4 vCPU / 16 GiB
  --from-snapshot SNAP    Create from a snapshot (e.g. one made with `bake`); keeps its size
  --claim-file PATH       Read a one-time OpenBot server claim from PATH (never echoed)
  --claim-env VAR         Read a one-time OpenBot server claim from environment variable VAR
  --always-on             Set auto-suspend and auto-hibernate timeouts to 0 (higher cost)
  --delete-after DUR      Destroy the machine after DUR (e.g. 2h, 7d) or at a UTC cron time
  --dry-run               Print the commands instead of running them

Examples:
  boxd-openbot create my-openbot
  boxd-openbot create my-openbot --size 4x16 --always-on --delete-after 7d
  boxd-openbot create my-openbot --claim-file ~/.config/openbot/claim
  boxd-openbot create my-openbot --claim-env OPENBOT_CLAIM   # VAR already exported
  boxd-openbot create my-openbot-2 --from-snapshot openbot-template
  boxd-openbot list
  boxd-openbot status my-openbot
  boxd-openbot logs my-openbot -n 50
  boxd-openbot bake my-openbot openbot-template
  boxd-openbot destroy my-openbot -y
EOF
}

usage_create() {
  cat <<'EOF'
Usage: boxd-openbot create NAME [--size 2x8|4x16] [--from-snapshot SNAP]
                               [--claim-file PATH | --claim-env VAR] [--always-on]
                               [--delete-after DUR] [--dry-run]

Creates a boxd machine labeled app=openbot, waits for it to be running, takes a
'pre-openbot' checkpoint, installs OpenBot (with the claim if one is given),
verifies `sudo openbot status`, takes an 'openbot-installed' checkpoint, and
prints next steps (ssh + `sudo openbot login` when no claim was given).

  --size 2x8|4x16       VM size (default 2x8). Not allowed with --from-snapshot:
                        snapshot restores keep the snapshot's size.
  --from-snapshot SNAP  Start from a snapshot (name, name@version, or id). If it
                        already contains OpenBot (command -v openbot), the install
                        and pre-openbot checkpoint are skipped unless a claim is
                        given (then the installer re-runs to redeem the claim).
  --claim-file PATH     One-time OpenBot server claim, read from PATH. The claim is
                        piped to the installer on stdin and never echoed.
  --claim-env VAR       One-time OpenBot server claim, read from environment
                        variable VAR (never from argv).
  --always-on           Set auto-suspend.timeout and auto-hibernate.timeout to 0 so
                        the VM never sleeps. Costs more: no idle-hibernation savings.
  --delete-after DUR    Passed to `boxd machine new`: destroy the machine after DUR
                        (3600, 90m, 2h, 7d) or at a UTC cron time. Irreversible.
  --dry-run             Print the commands instead of running them.

Claims come from the OpenBot desktop app: Add server -> Other options -> New
server on another computer. They work once and expire after 15 minutes.
EOF
}

usage_bake() {
  cat <<'EOF'
Usage: boxd-openbot bake NAME SNAP [--dry-run]

Checks `sudo openbot status` on NAME, warns if the server is signed in, then saves
a boxd snapshot named SNAP (memory + disk) to use as a template:

  boxd-openbot create another-server --from-snapshot SNAP

Bake a freshly installed, not-yet-signed-in server: a snapshot of a signed-in
server copies its OpenBot identity and data to every machine made from it.
EOF
}

usage_status() {
  cat <<'EOF'
Usage: boxd-openbot status NAME [--dry-run]

Shows the boxd machine status (from `boxd machine get NAME --json`) and then runs
`sudo openbot status` inside the machine.
EOF
}

usage_list() {
  cat <<'EOF'
Usage: boxd-openbot list [--dry-run]

Lists machines labeled app=openbot via `boxd machine list --label app=openbot --json`.
EOF
}

usage_logs() {
  cat <<'EOF'
Usage: boxd-openbot logs NAME [-n N] [--dry-run]

Detects the OpenBot systemd unit(s) inside the machine with
`systemctl list-units --all | grep -i openbot` and prints the last N journal
lines (default 100) with `sudo journalctl -u <unit> ... --no-pager`.
EOF
}

usage_destroy() {
  cat <<'EOF'
Usage: boxd-openbot destroy NAME [-y] [--dry-run]

Destroys the machine with `boxd machine remove NAME -y --json`. Asks for
confirmation first unless -y is given. The disk and everything on it is gone.
EOF
}

# ---------------------------------------------------------------------------
# Commands
# ---------------------------------------------------------------------------

cmd_create() {
  local name="" size="2x8" size_given=0 snap="" claim_file="" claim_env=""
  local always_on=0 delete_after="" delete_given=0

  while [ "$#" -gt 0 ]; do
    case $1 in
      --size)
        [ "$#" -ge 2 ] || die "--size needs a value (2x8 or 4x16)"
        size="$2"
        size_given=1
        shift 2
        ;;
      --size=*)
        size="${1#--size=}"
        size_given=1
        shift
        ;;
      --from-snapshot)
        [ "$#" -ge 2 ] || die "--from-snapshot needs a snapshot name, name@version, or id"
        snap="$2"
        shift 2
        ;;
      --from-snapshot=*)
        snap="${1#--from-snapshot=}"
        shift
        ;;
      --claim-file)
        [ "$#" -ge 2 ] || die "--claim-file needs a path"
        claim_file="$2"
        shift 2
        ;;
      --claim-file=*)
        claim_file="${1#--claim-file=}"
        shift
        ;;
      --claim-env)
        [ "$#" -ge 2 ] || die "--claim-env needs an environment variable name"
        claim_env="$2"
        shift 2
        ;;
      --claim-env=*)
        claim_env="${1#--claim-env=}"
        shift
        ;;
      --always-on)
        always_on=1
        shift
        ;;
      --delete-after)
        [ "$#" -ge 2 ] || die "--delete-after needs a duration or cron expression"
        delete_after="$2"
        delete_given=1
        shift 2
        ;;
      --delete-after=*)
        delete_after="${1#--delete-after=}"
        delete_given=1
        shift
        ;;
      --dry-run)
        DRY_RUN=1
        shift
        ;;
      -h | --help)
        usage_create
        exit 0
        ;;
      -*)
        die "unknown option for create: $1 (try 'boxd-openbot create --help')"
        ;;
      *)
        [ -z "$name" ] || die "unexpected argument for create: $1"
        name="$1"
        shift
        ;;
    esac
  done

  [ -n "$name" ] || die "create needs a machine name (try 'boxd-openbot create --help')"
  validate_name "$name" "machine name"

  if [ -n "$claim_file" ] && [ -n "$claim_env" ]; then
    die "use only one of --claim-file and --claim-env"
  fi

  local has_claim=0
  if [ -n "$claim_file" ] || [ -n "$claim_env" ]; then
    has_claim=1
  fi

  if [ "$size_given" -eq 1 ] && [ -n "$snap" ]; then
    die "--size cannot be combined with --from-snapshot (a snapshot restore keeps its source's size)"
  fi
  local vcpu="" memory=""
  case $size in
    2x8)
      vcpu=2
      memory=8G
      ;;
    4x16)
      vcpu=4
      memory=16G
      ;;
    *)
      die "unsupported --size '$size' (supported: 2x8, 4x16)"
      ;;
  esac

  if [ -n "$snap" ]; then
    validate_snapshot_ref "$snap"
  fi
  if [ "$delete_given" -eq 1 ]; then
    [ -n "$delete_after" ] || die "--delete-after needs a non-empty duration or cron expression"
    case $delete_after in
      -*) die "--delete-after value must not start with '-'" ;;
    esac
  fi

  # Used as the OpenBot server name for --name (with a claim) and in the login hint.
  local ob_name=""
  ob_name=$(openbot_name_for "$name")

  # ----- dry run: validate inputs, print the plan, run nothing -----
  if [ "$DRY_RUN" -eq 1 ]; then
    if [ "$has_claim" -eq 1 ]; then
      # Validate the claim source without ever printing its contents.
      load_claim "$claim_file" "$claim_env" >/dev/null
    fi

    local new_line="boxd machine new $name"
    if [ -n "$snap" ]; then
      new_line="$new_line --from-snapshot $snap"
    else
      new_line="$new_line --vcpu $vcpu --memory $memory"
    fi
    new_line="$new_line --label $OPENBOT_LABEL"
    if [ -n "$delete_after" ]; then
      new_line="$new_line --delete-after '$delete_after'"
    fi
    new_line="$new_line --json"

    dry "$new_line"
    dry "boxd machine get $name --json    # poll until \"status\" is \"running\""
    if [ "$always_on" -eq 1 ]; then
      dry "boxd machine config set $name auto-suspend.timeout 0 --json"
      dry "boxd machine config set $name auto-hibernate.timeout 0 --json"
    fi
    dry "boxd machine exec $name -- '$(remote_probe_openbot)'"
    if [ -n "$snap" ] && [ "$has_claim" -eq 0 ]; then
      info "# If the snapshot already contains OpenBot (the probe prints \"yes\"), the next two commands are skipped."
    fi
    dry "boxd machine checkpoint save $name pre-openbot --json"
    dry_install_preview "$name" "$ob_name" "$has_claim"
    dry "boxd machine exec $name -- 'sudo openbot status'"
    dry "boxd machine checkpoint save $name openbot-installed --json"
    print_next_steps "$name" "$has_claim" "$always_on" "$delete_after" "$ob_name" "dry-run"
    return 0
  fi

  # ----- real run: preflight everything local before creating a VM -----

  need_boxd
  command -v curl >/dev/null 2>&1 || die "curl is required to fetch the OpenBot installer"

  local claim=""
  if [ "$has_claim" -eq 1 ]; then
    claim=$(load_claim "$claim_file" "$claim_env")
    [ -n "$claim" ] || die "no claim was read; refusing to continue with an empty claim"
  fi

  step "Creating machine $name"
  local -a new_cmd=("$BOXD" machine new "$name")
  if [ -n "$snap" ]; then
    new_cmd+=("--from-snapshot=$snap")
  else
    new_cmd+=(--vcpu "$vcpu" --memory "$memory")
  fi
  new_cmd+=(--label "$OPENBOT_LABEL")
  if [ -n "$delete_after" ]; then
    new_cmd+=("--delete-after=$delete_after")
  fi
  new_cmd+=(--json)

  local new_out=""
  if ! new_out=$("${new_cmd[@]}"); then
    claim=""
    die "boxd machine new failed for $name ${snap:+(snapshot $snap)}"
  fi
  local url=""
  url=$(printf '%s\n' "$new_out" | json_str url)

  wait_for_running "$name"

  if [ "$always_on" -eq 1 ]; then
    step "Disabling idle sleep (--always-on)"
    if ! "$BOXD" machine config set "$name" auto-suspend.timeout 0 --json >/dev/null; then
      claim=""
      die "could not set auto-suspend.timeout to 0 on $name"
    fi
    if ! "$BOXD" machine config set "$name" auto-hibernate.timeout 0 --json >/dev/null; then
      claim=""
      die "could not set auto-hibernate.timeout to 0 on $name"
    fi
    info "auto-suspend.timeout=0, auto-hibernate.timeout=0 (always-on; see the cost note below)"
  fi

  step "Checking whether OpenBot is already installed"
  local probe=""
  if ! probe=$("$BOXD" machine exec "$name" -- "$(remote_probe_openbot)"); then
    claim=""
    die "could not probe $name for OpenBot"
  fi
  local has_openbot=0
  case $(printf '%s' "$probe" | tr -d '[:space:]') in
    yes) has_openbot=1 ;;
  esac

  if [ "$has_openbot" -eq 1 ] && [ "$has_claim" -eq 0 ]; then
    info "OpenBot is already installed in this image; skipping the install (and the pre-openbot checkpoint)."
    step "Verifying OpenBot"
    if ! "$BOXD" machine exec "$name" -- 'sudo openbot status'; then
      die "'sudo openbot status' failed on $name (try: boxd-openbot logs $name)"
    fi
    step "Saving checkpoint openbot-installed"
    if ! "$BOXD" machine checkpoint save "$name" openbot-installed --json >/dev/null; then
      die "could not save checkpoint 'openbot-installed' on $name"
    fi
  else
    step "Saving checkpoint pre-openbot"
    if ! "$BOXD" machine checkpoint save "$name" pre-openbot --json >/dev/null; then
      claim=""
      die "could not save checkpoint 'pre-openbot' on $name"
    fi

    step "Installing OpenBot"
    if ! install_openbot "$name" "$claim" "$ob_name"; then
      claim=""
      cat >&2 <<EOF

boxd-openbot: OpenBot install failed on $name.
  The machine is still running and has a 'pre-openbot' checkpoint.
  Inspect logs:  boxd-openbot logs $name
  Roll back:     boxd machine checkpoint restore $name pre-openbot -y
  Destroy it:    boxd-openbot destroy $name
EOF
      exit 1
    fi
    claim=""

    step "Verifying OpenBot"
    if ! "$BOXD" machine exec "$name" -- 'sudo openbot status'; then
      die "OpenBot was installed on $name but 'sudo openbot status' failed (try: boxd-openbot logs $name)"
    fi

    step "Saving checkpoint openbot-installed"
    if ! "$BOXD" machine checkpoint save "$name" openbot-installed --json >/dev/null; then
      die "could not save checkpoint 'openbot-installed' on $name"
    fi
  fi

  info ""
  info "Machine $name is ready${url:+ at https://$url}."
  print_next_steps "$name" "$has_claim" "$always_on" "$delete_after" "$ob_name" "real"
}

cmd_bake() {
  local name="" snap=""

  while [ "$#" -gt 0 ]; do
    case $1 in
      --dry-run)
        DRY_RUN=1
        shift
        ;;
      -h | --help)
        usage_bake
        exit 0
        ;;
      -*)
        die "unknown option for bake: $1 (try 'boxd-openbot bake --help')"
        ;;
      *)
        if [ -z "$name" ]; then
          name="$1"
        elif [ -z "$snap" ]; then
          snap="$1"
        else
          die "unexpected argument for bake: $1"
        fi
        shift
        ;;
    esac
  done

  [ -n "$name" ] && [ -n "$snap" ] || die "usage: boxd-openbot bake NAME SNAP"
  validate_name "$name" "machine name"
  validate_name "$snap" "snapshot name"

  if [ "$DRY_RUN" -eq 1 ]; then
    dry "boxd machine exec $name -- 'sudo openbot status'"
    dry "boxd snapshots save $name $snap --json"
    info "# bake reads 'sudo openbot status', warns if the server is signed in, then saves the snapshot."
    return 0
  fi

  need_boxd

  step "Checking OpenBot on $name"
  local status_out=""
  if ! status_out=$("$BOXD" machine exec "$name" -- 'sudo openbot status' 2>&1); then
    [ -z "$status_out" ] || printf '%s\n' "$status_out" >&2
    die "could not read 'openbot status' on $name; is OpenBot installed and running? (try: boxd-openbot status $name)"
  fi
  printf '%s\n' "$status_out"

  warn "a boxd snapshot captures this server's memory and disk right now: OpenBot data, agent workspaces and anything else on the VM."
  if grep -q '^Account: [^ ]*@' <<<"$status_out"; then
    warn "$name is SIGNED IN to an OpenBot account. Snapshot '$snap' will copy that identity to every machine created from it. Bake a fresh, not-yet-signed-in server for a reusable template."
  else
    info "$name is not signed in to an OpenBot account: a good state for a reusable template."
  fi

  step "Saving snapshot $snap from $name"
  if ! "$BOXD" snapshots save "$name" "$snap" --json; then
    die "boxd snapshots save failed for $name -> $snap"
  fi

  printf '\nSnapshot %s saved. Create a server from it with:\n  boxd-openbot create <name> --from-snapshot %s\n' "$snap" "$snap"
}

cmd_status() {
  local name=""

  while [ "$#" -gt 0 ]; do
    case $1 in
      --dry-run)
        DRY_RUN=1
        shift
        ;;
      -h | --help)
        usage_status
        exit 0
        ;;
      -*)
        die "unknown option for status: $1 (try 'boxd-openbot status --help')"
        ;;
      *)
        [ -z "$name" ] || die "unexpected argument for status: $1"
        name="$1"
        shift
        ;;
    esac
  done

  [ -n "$name" ] || die "usage: boxd-openbot status NAME"
  validate_name "$name" "machine name"

  if [ "$DRY_RUN" -eq 1 ]; then
    dry "boxd machine get $name --json"
    dry "boxd machine exec $name -- 'sudo openbot status'"
    return 0
  fi

  need_boxd

  local json=""
  if ! json=$("$BOXD" machine get "$name" --json); then
    die "could not get machine $name"
  fi

  local v_name="" v_status="" v_size="" v_url="" v_ssh="" v_susp="" v_hib="" v_del=""
  v_name=$(printf '%s\n' "$json" | json_str name)
  v_status=$(printf '%s\n' "$json" | json_str status)
  v_size=$(printf '%s\n' "$json" | json_str size)
  v_url=$(printf '%s\n' "$json" | json_str url)
  v_ssh=$(printf '%s\n' "$json" | json_str ssh)
  v_susp=$(printf '%s\n' "$json" | json_str auto_suspend)
  v_hib=$(printf '%s\n' "$json" | json_str auto_hibernate)
  v_del=$(printf '%s\n' "$json" | json_str delete_after)
  [ -n "$v_name" ] || v_name="$name"
  [ -n "$v_status" ] || v_status="unknown"
  [ -n "$v_size" ] || v_size="-"
  [ -n "$v_url" ] || v_url="-"
  [ -n "$v_ssh" ] || v_ssh="-"
  [ -n "$v_susp" ] || v_susp="-"
  [ -n "$v_hib" ] || v_hib="-"
  [ -n "$v_del" ] || v_del="-"

  printf 'Machine:  %s\n' "$v_name"
  printf 'Status:   %s\n' "$v_status"
  printf 'Size:     %s\n' "$v_size"
  printf 'URL:      %s\n' "$v_url"
  printf 'SSH:      %s\n' "$v_ssh"
  printf 'Sleep:    auto-suspend %s, auto-hibernate %s\n' "$v_susp" "$v_hib"
  printf 'Delete:   %s\n' "$v_del"
  printf '\n--- sudo openbot status ---\n'
  if ! "$BOXD" machine exec "$name" -- 'sudo openbot status'; then
    die "'sudo openbot status' failed on $name (is OpenBot installed? is the machine running? try: boxd-openbot logs $name)"
  fi
}

cmd_list() {
  while [ "$#" -gt 0 ]; do
    case $1 in
      --dry-run)
        DRY_RUN=1
        shift
        ;;
      -h | --help)
        usage_list
        exit 0
        ;;
      *)
        die "unexpected argument for list: $1"
        ;;
    esac
  done

  if [ "$DRY_RUN" -eq 1 ]; then
    dry "boxd machine list --label $OPENBOT_LABEL --json"
    return 0
  fi

  need_boxd

  local json=""
  if ! json=$("$BOXD" machine list --label "$OPENBOT_LABEL" --json); then
    die "boxd machine list failed"
  fi

  local compact=""
  compact=$(printf '%s' "$json" | tr -d '[:space:]')
  if [ -z "$compact" ] || [ "$compact" = "[]" ]; then
    info "No machines labeled $OPENBOT_LABEL."
    return 0
  fi

  local rows=""
  rows=$(printf '%s\n' "$json" | list_rows)
  if [ -z "$rows" ]; then
    # Unexpected JSON shape: show it raw rather than losing information.
    printf '%s\n' "$json"
    return 0
  fi

  {
    printf 'NAME\tSTATUS\tSIZE\tURL\tDELETE-AFTER\n'
    printf '%s\n' "$rows"
  } | format_table
}

cmd_logs() {
  local name="" lines="$DEFAULT_LOG_LINES"

  while [ "$#" -gt 0 ]; do
    case $1 in
      --dry-run)
        DRY_RUN=1
        shift
        ;;
      -h | --help)
        usage_logs
        exit 0
        ;;
      -n)
        [ "$#" -ge 2 ] || die "-n needs a line count"
        lines="$2"
        shift 2
        ;;
      -n*)
        lines="${1#-n}"
        shift
        ;;
      -*)
        die "unknown option for logs: $1 (try 'boxd-openbot logs --help')"
        ;;
      *)
        [ -z "$name" ] || die "unexpected argument for logs: $1"
        name="$1"
        shift
        ;;
    esac
  done

  [ -n "$name" ] || die "usage: boxd-openbot logs NAME [-n N]"
  validate_name "$name" "machine name"
  case $lines in
    '' | *[!0-9]*) die "-n needs a positive integer, got '$lines'" ;;
  esac
  if [ "$lines" -lt 1 ] || [ "$lines" -gt 100000 ]; then
    die "-n must be between 1 and 100000"
  fi

  # Runs inside the VM with POSIX sh. It detects every loaded systemd unit whose
  # name or description mentions openbot, then journals those units.
  # shellcheck disable=SC2016
  local remote='units=$(systemctl list-units --all --no-legend --plain 2>/dev/null | grep -i openbot | awk "{print \$1}"); [ -n "$units" ] || { echo "No systemd unit matching openbot was found." >&2; exit 1; }; set --; for u in $units; do set -- "$@" -u "$u"; done; sudo journalctl "$@" -n '"$lines"' --no-pager'

  if [ "$DRY_RUN" -eq 1 ]; then
    dry "boxd machine exec $name -- '$remote'"
    return 0
  fi

  need_boxd
  "$BOXD" machine exec "$name" -- "$remote"
}

cmd_destroy() {
  local name="" assume_yes=0

  while [ "$#" -gt 0 ]; do
    case $1 in
      -y | --yes)
        assume_yes=1
        shift
        ;;
      --dry-run)
        DRY_RUN=1
        shift
        ;;
      -h | --help)
        usage_destroy
        exit 0
        ;;
      -*)
        die "unknown option for destroy: $1 (try 'boxd-openbot destroy --help')"
        ;;
      *)
        [ -z "$name" ] || die "unexpected argument for destroy: $1"
        name="$1"
        shift
        ;;
    esac
  done

  [ -n "$name" ] || die "usage: boxd-openbot destroy NAME [-y]"
  validate_name "$name" "machine name"

  if [ "$DRY_RUN" -eq 1 ]; then
    dry "boxd machine remove $name -y --json"
    return 0
  fi

  need_boxd

  if [ "$assume_yes" -ne 1 ]; then
    if [ ! -t 0 ]; then
      die "refusing to destroy $name without -y (stdin is not a terminal)"
    fi
    local reply=""
    printf 'Destroy machine %s and everything on it? This cannot be undone. [y/N] ' "$name"
    if ! read -r reply; then
      reply=""
    fi
    case $reply in
      y | Y | yes | YES | Yes) ;;
      *)
        info "Aborted."
        return 0
        ;;
    esac
  fi

  step "Destroying $name"
  if ! "$BOXD" machine remove "$name" -y --json >/dev/null; then
    die "failed to remove $name"
  fi
  info "Machine $name destroyed."
}

main() {
  while [ "$#" -gt 0 ]; do
    case $1 in
      --dry-run)
        DRY_RUN=1
        shift
        ;;
      -h | --help | help)
        usage
        exit 0
        ;;
      -V | --version)
        printf 'boxd-openbot 1.0.0\n'
        exit 0
        ;;
      --)
        shift
        break
        ;;
      -*)
        die "unknown global option: $1 (try 'boxd-openbot --help')"
        ;;
      *)
        break
        ;;
    esac
  done

  [ "$#" -gt 0 ] || {
    usage >&2
    exit 2
  }

  local cmd="$1"
  shift

  case $cmd in
    create) cmd_create "$@" ;;
    bake) cmd_bake "$@" ;;
    status) cmd_status "$@" ;;
    list | ls) cmd_list "$@" ;;
    logs) cmd_logs "$@" ;;
    destroy | rm) cmd_destroy "$@" ;;
    help)
      usage
      exit 0
      ;;
    *)
      die "unknown command: $cmd (try 'boxd-openbot --help')"
      ;;
  esac
}

main "$@"
