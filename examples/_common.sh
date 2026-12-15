# shellcheck shell=bash
# Shared setup for the examples. Source it; don't run it.
#
# Needs BOXD_API_KEY (create one at https://app.boxd.sh/keys).
# Runs `npx https://github.com/vkieling/boxd-openbot/archive/refs/heads/main.tar.gz` by default. Set BOXD_OPENBOT_BIN to use another command,
# for example from a checkout: export BOXD_OPENBOT_BIN="node dist/cli.js"
#
# Machines are destroyed when the script exits, unless you pass --keep.

set -euo pipefail

: "${BOXD_API_KEY:?set BOXD_API_KEY (create one at https://app.boxd.sh/keys)}"

# The CLI command, split on whitespace so BOXD_OPENBOT_BIN can hold arguments.
# `--yes` keeps npx from asking before it downloads the package.
read -r -a BOXD_OPENBOT <<<"${BOXD_OPENBOT_BIN:-npx --yes https://github.com/vkieling/boxd-openbot/archive/refs/heads/main.tar.gz}"

# One suffix per run, so the names of one example sort together and stay unique.
RUN_SUFFIX="$(printf '%04x%02x' $((RANDOM % 65536)) $((RANDOM % 256)))"

KEEP=0
CREATED=()

boxd_openbot() {
	"${BOXD_OPENBOT[@]}" "$@"
}

new_name() { # PREFIX
	printf 'ob-%s-%s' "$1" "$RUN_SUFFIX"
}

register_machine() { # NAME
	CREATED+=("$1")
}

parse_keep_flag() { # "$@"
	local arg
	for arg in "$@"; do
		case "$arg" in
			--keep) KEEP=1 ;;
			-h | --help)
				printf 'Usage: %s [--keep]\n' "$0"
				exit 0
				;;
			*)
				printf '%s: unknown option: %s (try --help)\n' "$0" "$arg" >&2
				exit 2
				;;
		esac
	done
}

cleanup() {
	local status=$?
	trap - EXIT

	if [ "$KEEP" -eq 1 ]; then
		if [ "${#CREATED[@]}" -gt 0 ]; then
			printf '\n==> Keeping machines: %s\n' "${CREATED[*]}"
		fi
		exit "$status"
	fi

	# Destroy in reverse order: forks before the machine they came from.
	local i
	i=$((${#CREATED[@]} - 1))
	while [ "$i" -ge 0 ]; do
		local name="${CREATED[$i]}"
		printf '\n==> Destroying %s\n' "$name"
		if ! boxd_openbot destroy "$name" -y >/dev/null; then
			printf 'boxd-openbot: could not destroy %s; remove it with: boxd-openbot destroy %s -y\n' "$name" "$name" >&2
		fi
		i=$((i - 1))
	done
	exit "$status"
}

trap cleanup EXIT
