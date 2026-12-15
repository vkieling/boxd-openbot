#!/usr/bin/env bash
# Create a small 1x4 OpenBot server that boxd deletes after one hour, show its
# status, and destroy it when the script exits unless you pass --keep.
# shellcheck disable=SC1091 # the path is relative to this script, not to where shellcheck runs
source "$(dirname "$0")/_common.sh"

parse_keep_flag "$@"

NAME="$(new_name quick)"
register_machine "$NAME"

printf '==> Creating %s (1x4, deleted by boxd after 1h)\n' "$NAME"
boxd_openbot create "$NAME" --size 1x4 --delete-after 1h

printf '\n==> Status of %s\n' "$NAME"
boxd_openbot status "$NAME"

printf '\n%s is installed but not signed in yet. To sign in:\n' "$NAME"
printf '  ssh %s.boxd\n' "$NAME"
printf '  sudo openbot login --name %s\n' "$NAME"
printf '\nboxd deletes %s after one hour, also if you pass --keep. Destroy it sooner with:\n' "$NAME"
printf '  boxd-openbot destroy %s -y\n' "$NAME"
