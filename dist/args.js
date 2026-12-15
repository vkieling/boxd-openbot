// Small dependency-free argv parser and command/help definitions.
const COMMAND_FLAGS = [
    {
        name: "dry-run",
        takesValue: false,
        description: "Print the commands instead of running them",
    },
    {
        name: "json",
        takesValue: false,
        description: "Print JSON output",
    },
];
const createHelp = `Usage: boxd-openbot create NAME [--size 1x4|2x8|4x16|8x32]
                               [--from-snapshot SNAP]
                               [--claim-file PATH | --claim-env VAR] [--always-on]
                               [--delete-after DUR|CRON] [--no-checkpoint]
                               [--with-clone] [--dry-run]

Creates a boxd machine labeled app=openbot and created-by=boxd-openbot, waits
up to 120 s for it to be running, takes a 'pre-openbot' checkpoint, installs
OpenBot (with the claim if one is given), verifies \`sudo openbot status\`,
takes an 'openbot-installed' checkpoint, and prints next steps (ssh +
\`sudo openbot login\` when no claim was given).

  --size 1x4|2x8|4x16|8x32  VM size (default 2x8). Not allowed with
                            --from-snapshot: snapshot restores keep the
                            snapshot's size.
  --from-snapshot SNAP      Start from a snapshot (name, name@version, or id).
                            If it already contains OpenBot (command -v openbot)
                            and no claim is given, the install and pre-openbot
                            checkpoint are skipped. With a claim, the installer
                            re-runs to redeem the claim.
  --claim-file PATH         One-time OpenBot server claim, read from PATH. The
                            claim is piped to the installer on stdin and never
                            echoed.
  --claim-env VAR           One-time OpenBot server claim, read from
                            environment variable VAR (never from argv).
  --always-on               Set auto-suspend.timeout and auto-hibernate.timeout
                            to 0 so the VM never sleeps. Costs more: no
                            idle-hibernation savings.
  --delete-after DUR|CRON   Destroy the machine after DUR (3600, 90m, 2h, 7d)
                            or at a UTC cron time. Irreversible.
  --no-checkpoint           Skip the pre-openbot and openbot-installed
                            checkpoints.
  --with-clone              After installing OpenBot, run the enable-clone
                            setup on the new machine (CLI and skill for user
                            openbot, OPENBOT_BOXD_API_KEY secret check and
                            drop-in, OpenBot restart; running chats are
                            interrupted).
  --dry-run                 Print the commands instead of running them.

Claims come from the OpenBot desktop app: Add server -> Other options -> New
server on another computer. They work once and expire after 15 minutes.`;
const enableCloneHelp = `Usage: boxd-openbot enable-clone NAME [--version REF] [--dry-run]

Prepares an existing boxd machine so an OpenBot agent on it can clone this
server with \`boxd-openbot fork --reidentify\` and the openbot-clone skill:
  a. installs boxd-openbot for user openbot in ~/.local from
     https://github.com/vkieling/boxd-openbot/archive/<REF>.tar.gz and copies
     skills/openbot-clone/SKILL.md from the installed package to
     ~/.claude/skills, ~/.codex/skills and ~/.agents/skills;
  b. checks that the account secret OPENBOT_BOXD_API_KEY exists with
     secrets.list(); if it does not, it still does (a), prints the exact
     one-time commands to create the key and secret, and says to re-run
     enable-clone afterwards;
  c. reads the secret placeholder from the machine's exec environment
     ($OPENBOT_BOXD_API_KEY as user boxd; never printed) and writes the systemd
     drop-in /etc/systemd/system/openbot.service.d/boxd-key.conf (mode 600)
     with Environment=OPENBOT_BOXD_API_KEY=<placeholder> and
     Environment=NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/boxd-egress.crt;
  d. runs systemctl daemon-reload and restarts OpenBot only if the drop-in
     changed; running chats are interrupted.

REF is a commit SHA or tag (default: main). The CLI tarball and the packaged
skill come from the same REF, so the installed CLI and skill match.

  --version REF  Git ref for the CLI tarball and packaged skill (default: main;
                 a commit SHA or tag).
  --dry-run      Print the steps and remote commands without calling boxd.

One-time setup on your computer when the secret is missing:
  boxd auth keys create openbot-clone --expires-in-secs=86400
  boxd env set OPENBOT_BOXD_API_KEY --secret --domains boxd.sh,*.boxd.sh --scope private`;
const doctorHelp = `Usage: boxd-openbot doctor [NAME] [--json]

Checks whether this machine is ready for the agent-driven clone.
Inside a boxd machine (no NAME; reads /etc/boxd/vm_name), checks as the current
user: CLI version, skill files in ~/.claude/skills, ~/.codex/skills and
~/.agents/skills, OPENBOT_BOXD_API_KEY in the environment, NODE_EXTRA_CA_CERTS
set with its file present, boxd reachable (getMachine(self)), egress changes
permitted (no-op setEgressAllow(self, current)), and a free machine slot
(using the org machine limit when available, otherwise counting machines and
warning that you may hit the org limit).
With NAME from outside, checks the machine over exec as user openbot: CLI
version, skill files and the OpenBot service drop-in containing both
Environment keys, plus the account secret OPENBOT_BOXD_API_KEY with
secrets.list().

Prints a ✓/✗ list with a one-line fix for each ✗. With --json prints
{checks:[{name,ok,detail,fix}]}. Exits 0 when every check passes and 1
otherwise.`;
const forkHelp = `Usage: boxd-openbot fork SRC NEW [--delete-after DUR] [--claim-file PATH | --claim-env VAR] [--reidentify] [--force] [--dry-run]

Forks the boxd machine SRC into a new machine NEW labeled app=openbot and
created-by=boxd-openbot.

Without --reidentify, fork checks \`sudo openbot status\` on SRC:
  - If SRC is signed in to OpenBot, fork refuses: a fork copies the machine's
    memory and disk, including the signed-in OpenBot server identity (account
    session + keyring), so both machines would claim to be the same server.
    Instead bake a server that is not signed in and create from the snapshot:
      boxd-openbot bake <unsigned-server> <snap>
      boxd-openbot create <name> --from-snapshot <snap>
    Pass --force to fork anyway (the fork copies the signed-in identity).
  - If SRC is signed out, fork forks and, with a claim, signs the fork in with
    \`sudo -u openbot -H openbot login --claim --name NEW\` (the claim travels
    only on stdin). Without a claim it prints ssh and \`sudo openbot login\`
    steps for the fork. If NEW is not a valid OpenBot server name, --name is
    omitted and the output says how to rename it.
  - If OpenBot is not installed on SRC (non-zero status with no status output),
    fork makes a plain machine fork.
  - If OpenBot status cannot be determined (exec error), fork refuses unless
    --force is given.

With --reidentify (requires a claim), fork clones a signed-in server, agents
included, into a new, separately registered server:
  1. Temporarily sets SRC's egress allowlist to boxd only (blocks OpenBot; the
     source is offline from OpenBot for about 1 s, then restored in finally).
  2. Forks SRC into NEW, which inherits the boxd-only allowlist so its copied
     OpenBot process cannot reach OpenBot's account service as the old identity.
  3. On the copy, still cut off from OpenBot: signs out locally (it can't
     reach OpenBot, so the source's session is not revoked), stops openbot,
     moves the copied server ID/key pair, session and analytics install ID to
     /var/lib/openbot/identity-from-SRC, regenerates the machine-id, restarts
     journald, starts openbot and waits up to 60 s for \`openbot status\` to
     answer signed out or unconfigured.
  4. Restores the source's original allowlist on the copy and restarts OpenBot
     (\`sudo systemctl restart openbot\`) so it starts fresh with internet. Then
     waits until \`sudo openbot status\` shows \`Account: signed out\` and
     \`Server: unconfigured\` with no loading/error on 3 consecutive polls
     (every 2 s, up to 90 s), signs in with
     \`sudo -u openbot -H openbot login --claim --name NEW\` (claim only on
     stdin), verifies both servers with \`sudo openbot status\`, and prints them.
  If the copy never becomes ready for a claim or the claim login fails, the
  copy is kept with its old identity removed and only the sign-in missing: get
  a NEW claim and run \`boxd-openbot signin NEW --claim-file PATH\` (or
  \`--claim-env VAR\`). Do not fork again.
  If this CLI runs inside the source VM, the copy's hostname is NEW and the
  duplicate CLI exits 0 silently without doing anything else.
  If anything else fails after the fork, the copy is left for inspection with
  its identity backup at /var/lib/openbot/identity-from-SRC and the output says
  how to destroy it.

  --delete-after DUR        Destroy the fork after DUR (3600, 90m, 2h, 7d).
  --claim-file PATH         One-time OpenBot server claim, read from PATH.
  --claim-env VAR           One-time OpenBot server claim, read from VAR.
  --reidentify              Clone a signed-in server, agents included, into a
                            separately registered server. Requires a claim.
  --force                   Fork a signed-in server (or when status is
                            unknown) anyway; the fork copies its identity.
  --dry-run                 Print the commands instead of running them.`;
const signinHelp = `Usage: boxd-openbot signin NAME [--claim-file PATH | --claim-env VAR] [--dry-run]

Signs an installed, not-signed-in OpenBot server on NAME in with a one-time
claim. First checks \`sudo openbot status\` on NAME and refuses if it is already
signed in (\`sudo openbot logout\` would be needed and is not done
automatically). Then waits until \`sudo openbot status\` shows
\`Account: signed out\` and \`Server: unconfigured\`, with no loading/error in
those lines, on 3 consecutive polls (every 2 s, up to 90 s), runs
\`sudo -u openbot -H openbot login --claim --name NAME\` (the claim travels only
on stdin; --name is omitted if NAME is not a valid OpenBot server name),
verifies that NAME is signed in, and prints next steps.

Use this to finish signing in a \`fork --reidentify\` copy with a NEW claim when
the copy exists with its old identity removed and only the sign-in is missing.

  --claim-file PATH  One-time OpenBot server claim, read from PATH (never echoed).
  --claim-env VAR    One-time OpenBot server claim, read from VAR (never echoed).
  --dry-run          Print the commands instead of running them.`;
const bakeHelp = `Usage: boxd-openbot bake NAME SNAP [--dry-run]

Checks \`sudo openbot status\` on NAME, warns if the server is signed in, then
saves a boxd snapshot named SNAP (memory + disk) to use as a template:

  boxd-openbot create another-server --from-snapshot SNAP

Bake a freshly installed, not-yet-signed-in server: a snapshot of a signed-in
server copies its OpenBot identity and data to every machine made from it.`;
const statusHelp = `Usage: boxd-openbot status NAME [--json] [--dry-run]

Shows the boxd machine status (from \`boxd machine get NAME --json\`) and then
runs \`sudo openbot status\` inside the machine. With --json prints one JSON
object combining the machine fields and the parsed OpenBot status.`;
const listHelp = `Usage: boxd-openbot list [--json] [--dry-run]

Lists machines labeled app=openbot via
\`boxd machine list --label app=openbot --json\`. With --json prints the raw
array as JSON instead of a table.`;
const logsHelp = `Usage: boxd-openbot logs NAME [-n N] [--dry-run]

Shows the last N journal lines of openbot.service (default 100) with
\`sudo journalctl -u openbot.service -n N --no-pager\`.`;
const destroyHelp = `Usage: boxd-openbot destroy NAME [-y] [--dry-run]

Destroys the machine with \`boxd machine remove NAME -y --json\`. Asks for
confirmation first unless -y is given. The disk and everything on it is gone.`;
export const COMMANDS = [
    {
        name: "create",
        aliases: [],
        usage: "boxd-openbot create NAME [options]",
        summary: "Create a boxd machine, install OpenBot, checkpoint, print next steps",
        minPositionals: 1,
        maxPositionals: 1,
        positionalNames: ["NAME"],
        flags: [
            ...COMMAND_FLAGS,
            {
                name: "size",
                takesValue: true,
                valueName: "SIZE",
                description: "VM size: 1x4, 2x8 (default), 4x16 or 8x32",
            },
            {
                name: "from-snapshot",
                takesValue: true,
                valueName: "SNAP",
                description: "Start from a snapshot (name, name@version, or id)",
            },
            {
                name: "claim-file",
                takesValue: true,
                valueName: "PATH",
                description: "Read a one-time OpenBot server claim from PATH",
            },
            {
                name: "claim-env",
                takesValue: true,
                valueName: "VAR",
                description: "Read a one-time OpenBot server claim from VAR",
            },
            {
                name: "always-on",
                takesValue: false,
                description: "Disable auto-suspend and auto-hibernate (higher cost)",
            },
            {
                name: "delete-after",
                takesValue: true,
                valueName: "DUR|CRON",
                description: "Destroy after DUR (3600, 90m, 2h, 7d) or UTC cron",
            },
            {
                name: "no-checkpoint",
                takesValue: false,
                description: "Skip the pre-openbot and openbot-installed checkpoints",
            },
            {
                name: "with-clone",
                takesValue: false,
                description: "Run the enable-clone setup on the new machine after installing OpenBot",
            },
        ],
        help: createHelp,
    },
    {
        name: "fork",
        aliases: [],
        usage: "boxd-openbot fork SRC NEW [--delete-after DUR] [--claim-file PATH | --claim-env VAR] [--reidentify] [--force]",
        summary: "Fork a machine as a new OpenBot server",
        minPositionals: 2,
        maxPositionals: 2,
        positionalNames: ["SRC", "NEW"],
        flags: [
            ...COMMAND_FLAGS,
            {
                name: "delete-after",
                takesValue: true,
                valueName: "DUR",
                description: "Destroy the fork after DUR (e.g. 2h, 7d)",
            },
            {
                name: "claim-file",
                takesValue: true,
                valueName: "PATH",
                description: "Read a one-time OpenBot server claim from PATH",
            },
            {
                name: "claim-env",
                takesValue: true,
                valueName: "VAR",
                description: "Read a one-time OpenBot server claim from VAR",
            },
            {
                name: "reidentify",
                takesValue: false,
                description: "Clone a signed-in server into a separately registered server (requires a claim)",
            },
            {
                name: "force",
                takesValue: false,
                description: "Fork a signed-in server anyway (copies its identity)",
            },
        ],
        help: forkHelp,
    },
    {
        name: "signin",
        aliases: [],
        usage: "boxd-openbot signin NAME [--claim-file PATH | --claim-env VAR]",
        summary: "Sign in an installed OpenBot server with a one-time claim",
        minPositionals: 1,
        maxPositionals: 1,
        positionalNames: ["NAME"],
        flags: [
            ...COMMAND_FLAGS,
            {
                name: "claim-file",
                takesValue: true,
                valueName: "PATH",
                description: "Read a one-time OpenBot server claim from PATH",
            },
            {
                name: "claim-env",
                takesValue: true,
                valueName: "VAR",
                description: "Read a one-time OpenBot server claim from VAR",
            },
        ],
        help: signinHelp,
    },
    {
        name: "enable-clone",
        aliases: [],
        usage: "boxd-openbot enable-clone NAME [--version REF]",
        summary: "Prepare a machine for agent-driven cloning with the openbot-clone skill",
        minPositionals: 1,
        maxPositionals: 1,
        positionalNames: ["NAME"],
        flags: [
            ...COMMAND_FLAGS,
            {
                name: "version",
                takesValue: true,
                valueName: "REF",
                description: "Git ref for the CLI tarball and packaged skill (default: main; a commit SHA or tag)",
            },
        ],
        help: enableCloneHelp,
    },
    {
        name: "doctor",
        aliases: [],
        usage: "boxd-openbot doctor [NAME]",
        summary: "Check clone setup inside a boxd machine or on a named machine",
        minPositionals: 0,
        maxPositionals: 1,
        positionalNames: ["NAME"],
        flags: [...COMMAND_FLAGS],
        help: doctorHelp,
    },
    {
        name: "bake",
        aliases: [],
        usage: "boxd-openbot bake NAME SNAP",
        summary: "Save an installed (ideally not signed-in) server as a reusable snapshot",
        minPositionals: 2,
        maxPositionals: 2,
        positionalNames: ["NAME", "SNAP"],
        flags: [...COMMAND_FLAGS],
        help: bakeHelp,
    },
    {
        name: "status",
        aliases: [],
        usage: "boxd-openbot status NAME",
        summary: "Show the boxd machine status and `sudo openbot status`",
        minPositionals: 1,
        maxPositionals: 1,
        positionalNames: ["NAME"],
        flags: [...COMMAND_FLAGS],
        help: statusHelp,
    },
    {
        name: "list",
        aliases: ["ls"],
        usage: "boxd-openbot list",
        summary: "List machines labeled app=openbot",
        minPositionals: 0,
        maxPositionals: 0,
        positionalNames: [],
        flags: [...COMMAND_FLAGS],
        help: listHelp,
    },
    {
        name: "logs",
        aliases: [],
        usage: "boxd-openbot logs NAME [-n N]",
        summary: "Show the last N lines (default 100) of the OpenBot systemd unit(s)",
        minPositionals: 1,
        maxPositionals: 1,
        positionalNames: ["NAME"],
        flags: [
            ...COMMAND_FLAGS,
            {
                name: "n",
                short: "n",
                takesValue: true,
                valueName: "N",
                description: "Number of journal lines (default 100)",
            },
        ],
        help: logsHelp,
    },
    {
        name: "destroy",
        aliases: ["rm"],
        usage: "boxd-openbot destroy NAME [-y]",
        summary: "Destroy a machine (asks for confirmation unless -y)",
        minPositionals: 1,
        maxPositionals: 1,
        positionalNames: ["NAME"],
        flags: [
            ...COMMAND_FLAGS,
            {
                name: "yes",
                short: "y",
                takesValue: false,
                description: "Skip the confirmation prompt",
            },
        ],
        help: destroyHelp,
    },
];
export const MAIN_USAGE = `boxd-openbot — one-command OpenBot servers on boxd cloud VMs

Usage:
  boxd-openbot [--dry-run] [--json] <command> [arguments] [--dry-run]
  boxd-openbot --help
  boxd-openbot <command> --help

Commands:
  create NAME [options]   Create a boxd machine, install OpenBot, checkpoint, print next steps
  fork SRC NEW [--delete-after DUR] [--claim-file PATH | --claim-env VAR] [--reidentify] [--force]
                          Fork a machine as another OpenBot server
  signin NAME [--claim-file PATH | --claim-env VAR]
                          Sign in an installed, not-signed-in OpenBot server with a one-time claim
  enable-clone NAME [--version REF]
                          Prepare NAME for agent-driven cloning (CLI and skill for openbot, secret drop-in)
  doctor [NAME]           Check clone setup inside a boxd machine or on NAME from outside
  bake NAME SNAP          Save an installed (ideally not signed-in) server as a reusable snapshot
  status NAME             Show the boxd machine status and \`sudo openbot status\`
  list                    List machines labeled app=openbot
  logs NAME [-n N]        Show the last N lines (default 100) of the OpenBot systemd unit(s)
  destroy NAME [-y]       Destroy a machine (asks for confirmation unless -y)

Global options:
  --dry-run               Print the boxd commands instead of running them
  --json                  Print machine output as JSON (status, list)
  -h, --help              Show this help
  -V, --version           Show the version

create options:
  --size 1x4|2x8|4x16|8x32  VM size (default 2x8)
  --from-snapshot SNAP      Create from a snapshot (e.g. one made with \`bake\`); keeps its size
  --claim-file PATH         Read a one-time OpenBot server claim from PATH (never echoed)
  --claim-env VAR           Read a one-time OpenBot server claim from environment variable VAR
  --always-on               Set auto-suspend and auto-hibernate timeouts to 0 (higher cost)
  --delete-after DUR|CRON   Destroy the machine after DUR (e.g. 2h, 7d) or at a UTC cron time
  --no-checkpoint           Skip the pre-openbot and openbot-installed checkpoints
  --with-clone              After installing OpenBot, prepare the machine for agent-driven cloning
  --dry-run                 Print the commands instead of running them

enable-clone options:
  --version REF             Git ref for the CLI tarball and packaged skill (default: main; a commit SHA or tag)

fork options:
  --delete-after DUR        Destroy the fork after DUR (e.g. 2h, 7d)
  --claim-file PATH         Read a one-time OpenBot server claim from PATH (never echoed)
  --claim-env VAR           Read a one-time OpenBot server claim from environment variable VAR
  --reidentify              Clone a signed-in server, agents included, into a separately registered server (requires a claim)
  --force                   Fork a signed-in server anyway (copies the OpenBot identity)

signin options:
  --claim-file PATH         Read a one-time OpenBot server claim from PATH (never echoed)
  --claim-env VAR           Read a one-time OpenBot server claim from environment variable VAR

Examples:
  boxd-openbot create my-openbot
  boxd-openbot create my-openbot --size 4x16 --always-on --delete-after 7d
  boxd-openbot create my-openbot --claim-file ~/.config/openbot/claim
  boxd-openbot create my-openbot --claim-env OPENBOT_CLAIM   # VAR already exported
  boxd-openbot create my-openbot-2 --from-snapshot openbot-template
  boxd-openbot fork my-openbot my-openbot-2
  boxd-openbot signin my-openbot --claim-file ~/.config/openbot/claim
  boxd-openbot enable-clone my-openbot
  boxd-openbot doctor my-openbot
  boxd-openbot list
  boxd-openbot status my-openbot
  boxd-openbot logs my-openbot -n 50
  boxd-openbot bake my-openbot openbot-template
  boxd-openbot destroy my-openbot -y`;
export function findCommand(name) {
    return COMMANDS.find((command) => command.name === name || command.aliases.includes(name));
}
export function commandHelp(name) {
    const command = findCommand(name);
    return command?.help;
}
function errorResult(message, usage, exitCode = 2) {
    return { kind: "error", message, usage, exitCode };
}
function splitLongOption(arg) {
    const body = arg.slice(2);
    const eq = body.indexOf("=");
    if (eq === -1) {
        return { name: body };
    }
    return { name: body.slice(0, eq), value: body.slice(eq + 1) };
}
export function parseArgs(argv) {
    let index = 0;
    const globalFlags = {};
    while (index < argv.length) {
        const arg = argv[index];
        if (arg === "--") {
            index += 1;
            break;
        }
        if (arg === "-h" || arg === "--help") {
            return { kind: "help", text: MAIN_USAGE };
        }
        if (arg === "-V" || arg === "--version") {
            return { kind: "version" };
        }
        if (arg === "--dry-run" || arg === "--json") {
            globalFlags[arg.slice(2)] = true;
            index += 1;
            continue;
        }
        if (arg.startsWith("-")) {
            return errorResult(`unknown global option: ${arg} (try 'boxd-openbot --help')`, MAIN_USAGE);
        }
        break;
    }
    const commandToken = argv[index];
    if (commandToken === undefined) {
        return errorResult("missing command (try 'boxd-openbot --help')", MAIN_USAGE);
    }
    index += 1;
    if (commandToken === "help") {
        const target = argv[index];
        if (target !== undefined) {
            const help = commandHelp(target);
            if (help === undefined) {
                return errorResult(`unknown command: ${target} (try 'boxd-openbot --help')`, MAIN_USAGE);
            }
            return { kind: "help", text: help };
        }
        return { kind: "help", text: MAIN_USAGE };
    }
    const spec = findCommand(commandToken);
    if (spec === undefined) {
        return errorResult(`unknown command: ${commandToken} (try 'boxd-openbot --help')`, MAIN_USAGE);
    }
    const positionals = [];
    const flags = { ...globalFlags };
    let afterDoubleDash = false;
    const usageError = (message) => errorResult(`${message} (try 'boxd-openbot ${spec.name} --help')`, `Usage: ${spec.usage}`);
    while (index < argv.length) {
        const arg = argv[index];
        if (afterDoubleDash) {
            positionals.push(arg);
            index += 1;
            continue;
        }
        if (arg === "--") {
            afterDoubleDash = true;
            index += 1;
            continue;
        }
        if (arg === "-h" || arg === "--help") {
            return { kind: "help", text: spec.help };
        }
        if (arg === "--dry-run" || arg === "--json") {
            flags[arg.slice(2)] = true;
            index += 1;
            continue;
        }
        if (arg.startsWith("--")) {
            const { name, value } = splitLongOption(arg);
            const flag = spec.flags.find((candidate) => candidate.name === name);
            if (flag === undefined) {
                return usageError(`unknown option for ${spec.name}: --${name}`);
            }
            if (flag.takesValue) {
                if (value !== undefined) {
                    flags[flag.name] = value;
                    index += 1;
                }
                else {
                    const next = argv[index + 1];
                    if (next === undefined) {
                        return usageError(`--${flag.name} needs a value${flag.valueName ? ` (${flag.valueName})` : ""}`);
                    }
                    flags[flag.name] = next;
                    index += 2;
                }
            }
            else {
                if (value !== undefined) {
                    return usageError(`option --${flag.name} does not take a value`);
                }
                flags[flag.name] = true;
                index += 1;
            }
            continue;
        }
        if (arg.startsWith("-") && arg.length > 1) {
            const flag = spec.flags.find((candidate) => candidate.short !== undefined && arg[1] === candidate.short);
            if (flag === undefined) {
                return usageError(`unknown option for ${spec.name}: ${arg}`);
            }
            if (!flag.takesValue) {
                if (arg.length !== 2) {
                    return usageError(`unknown option for ${spec.name}: ${arg}`);
                }
                flags[flag.name] = true;
                index += 1;
            }
            else {
                let value = arg.slice(2);
                if (value.startsWith("=")) {
                    value = value.slice(1);
                }
                if (value.length > 0) {
                    flags[flag.name] = value;
                    index += 1;
                }
                else {
                    const next = argv[index + 1];
                    if (next === undefined) {
                        return usageError(`-${flag.short ?? flag.name} needs a value${flag.valueName ? ` (${flag.valueName})` : ""}`);
                    }
                    flags[flag.name] = next;
                    index += 2;
                }
            }
            continue;
        }
        positionals.push(arg);
        index += 1;
    }
    if (positionals.length < spec.minPositionals) {
        const missing = spec.positionalNames.slice(positionals.length).join(" ");
        return errorResult(`${spec.name} needs ${missing} (try 'boxd-openbot ${spec.name} --help')`, `Usage: ${spec.usage}`);
    }
    if (positionals.length > spec.maxPositionals) {
        const extra = positionals[spec.maxPositionals] ?? "";
        return usageError(`unexpected argument for ${spec.name}: ${extra}`);
    }
    return {
        kind: "run",
        command: spec,
        args: { command: spec.name, positionals, flags },
    };
}
export function flagString(args, name) {
    const value = args.flags[name];
    return typeof value === "string" ? value : undefined;
}
export function flagBool(args, name) {
    const value = args.flags[name];
    return value === true || value === "true";
}
//# sourceMappingURL=args.js.map