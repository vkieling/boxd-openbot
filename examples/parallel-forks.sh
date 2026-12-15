#!/usr/bin/env bash
# Create one not-signed-in OpenBot server, fork it twice, and list the machines.
# Destroys the forks and the base when the script exits unless you pass --keep.
# shellcheck disable=SC1091 # the path is relative to this script, not to where shellcheck runs
source "$(dirname "$0")/_common.sh"

parse_keep_flag "$@"

BASE="$(new_name base)"
FORK_A="$(new_name fork-a)"
FORK_B="$(new_name fork-b)"
register_machine "$BASE"
register_machine "$FORK_A"
register_machine "$FORK_B"

printf '==> Creating the base server %s (1x4, not signed in)\n' "$BASE"
boxd_openbot create "$BASE" --size 1x4

printf '\n==> Forking %s into %s\n' "$BASE" "$FORK_A"
boxd_openbot fork "$BASE" "$FORK_A"

printf '\n==> Forking %s into %s\n' "$BASE" "$FORK_B"
boxd_openbot fork "$BASE" "$FORK_B"

printf '\n==> OpenBot machines\n'
boxd_openbot list

printf '\n%s and %s are copies of %s and are not signed in.\n' "$FORK_A" "$FORK_B" "$BASE"
printf 'Sign each one in over SSH when you need it:\n'
printf '  ssh %s.boxd   # then: sudo openbot login --name %s\n' "$FORK_A" "$FORK_A"
printf '  ssh %s.boxd   # then: sudo openbot login --name %s\n' "$FORK_B" "$FORK_B"
printf '\nA fork of a signed-in server starts with the same OpenBot identity. Do not run two copies at once.\n'
printf 'To make more unsigned-in copies later: boxd-openbot bake %s <snapshot>\n' "$BASE"
