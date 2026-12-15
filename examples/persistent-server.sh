#!/usr/bin/env bash
# Create a server and put it to sleep. A hibernated machine keeps its disk and
# memory; the next boxd connection wakes it. Destroys it when the script exits
# unless you pass --keep.
# shellcheck disable=SC1091 # the path is relative to this script, not to where shellcheck runs
source "$(dirname "$0")/_common.sh"

parse_keep_flag "$@"

NAME="$(new_name persist)"
register_machine "$NAME"

printf '==> Creating %s (2x8)\n' "$NAME"
boxd_openbot create "$NAME" --size 2x8

if command -v boxd >/dev/null 2>&1; then
	printf '\n==> Hibernating %s with the boxd CLI\n' "$NAME"
	boxd machine hibernate "$NAME"
else
	printf '\n==> Skipping hibernate: the boxd CLI is not on PATH.\n'
	printf '    Install the boxd CLI, or hibernate %s from the boxd console.\n' "$NAME"
	printf '    Until then, boxd idle timers decide when the machine sleeps.\n'
fi

printf '\n==> Status of %s\n' "$NAME"
boxd_openbot status "$NAME"

printf '\nA hibernated machine wakes only on a new boxd connection (SSH, or exec from this tool),\n'
printf 'not on OpenBot relay traffic. Use --always-on when the server must stay awake 24/7.\n'
