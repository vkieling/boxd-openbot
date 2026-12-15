export interface FlagSpec {
    name: string;
    short?: string;
    takesValue: boolean;
    valueName?: string;
    description: string;
}
export interface CommandSpec {
    name: string;
    aliases: string[];
    usage: string;
    summary: string;
    minPositionals: number;
    maxPositionals: number;
    positionalNames: string[];
    flags: FlagSpec[];
    help: string;
}
export declare const COMMANDS: CommandSpec[];
export declare const MAIN_USAGE = "boxd-openbot \u2014 one-command OpenBot servers on boxd cloud VMs\n\nUsage:\n  boxd-openbot [--dry-run] [--json] <command> [arguments] [--dry-run]\n  boxd-openbot --help\n  boxd-openbot <command> --help\n\nCommands:\n  create NAME [options]   Create a boxd machine, install OpenBot, checkpoint, print next steps\n  fork SRC NEW [--delete-after DUR] [--claim-file PATH | --claim-env VAR] [--reidentify] [--force]\n                          Fork a machine as another OpenBot server\n  signin NAME [--claim-file PATH | --claim-env VAR]\n                          Sign in an installed, not-signed-in OpenBot server with a one-time claim\n  enable-clone NAME [--version REF]\n                          Prepare NAME for agent-driven cloning (CLI and skill for openbot, secret drop-in)\n  doctor [NAME]           Check clone setup inside a boxd machine or on NAME from outside\n  bake NAME SNAP          Save an installed (ideally not signed-in) server as a reusable snapshot\n  status NAME             Show the boxd machine status and `sudo openbot status`\n  list                    List machines labeled app=openbot\n  logs NAME [-n N]        Show the last N lines (default 100) of the OpenBot systemd unit(s)\n  destroy NAME [-y]       Destroy a machine (asks for confirmation unless -y)\n\nGlobal options:\n  --dry-run               Print the boxd commands instead of running them\n  --json                  Print machine output as JSON (status, list)\n  -h, --help              Show this help\n  -V, --version           Show the version\n\ncreate options:\n  --size 1x4|2x8|4x16|8x32  VM size (default 2x8)\n  --from-snapshot SNAP      Create from a snapshot (e.g. one made with `bake`); keeps its size\n  --claim-file PATH         Read a one-time OpenBot server claim from PATH (never echoed)\n  --claim-env VAR           Read a one-time OpenBot server claim from environment variable VAR\n  --always-on               Set auto-suspend and auto-hibernate timeouts to 0 (higher cost)\n  --delete-after DUR|CRON   Destroy the machine after DUR (e.g. 2h, 7d) or at a UTC cron time\n  --no-checkpoint           Skip the pre-openbot and openbot-installed checkpoints\n  --with-clone              After installing OpenBot, prepare the machine for agent-driven cloning\n  --dry-run                 Print the commands instead of running them\n\nenable-clone options:\n  --version REF             Git ref for the CLI tarball and packaged skill (default: main; a commit SHA or tag)\n\nfork options:\n  --delete-after DUR        Destroy the fork after DUR (e.g. 2h, 7d)\n  --claim-file PATH         Read a one-time OpenBot server claim from PATH (never echoed)\n  --claim-env VAR           Read a one-time OpenBot server claim from environment variable VAR\n  --reidentify              Clone a signed-in server, agents included, into a separately registered server (requires a claim)\n  --force                   Fork a signed-in server anyway (copies the OpenBot identity)\n\nsignin options:\n  --claim-file PATH         Read a one-time OpenBot server claim from PATH (never echoed)\n  --claim-env VAR           Read a one-time OpenBot server claim from environment variable VAR\n\nExamples:\n  boxd-openbot create my-openbot\n  boxd-openbot create my-openbot --size 4x16 --always-on --delete-after 7d\n  boxd-openbot create my-openbot --claim-file ~/.config/openbot/claim\n  boxd-openbot create my-openbot --claim-env OPENBOT_CLAIM   # VAR already exported\n  boxd-openbot create my-openbot-2 --from-snapshot openbot-template\n  boxd-openbot fork my-openbot my-openbot-2\n  boxd-openbot signin my-openbot --claim-file ~/.config/openbot/claim\n  boxd-openbot enable-clone my-openbot\n  boxd-openbot doctor my-openbot\n  boxd-openbot list\n  boxd-openbot status my-openbot\n  boxd-openbot logs my-openbot -n 50\n  boxd-openbot bake my-openbot openbot-template\n  boxd-openbot destroy my-openbot -y";
export interface ParsedArgs {
    command?: string;
    positionals: string[];
    flags: Record<string, string | boolean>;
}
export type ParseResult = {
    kind: "help";
    text: string;
} | {
    kind: "version";
} | {
    kind: "run";
    command: CommandSpec;
    args: ParsedArgs;
} | {
    kind: "error";
    message: string;
    usage: string;
    exitCode: number;
};
export declare function findCommand(name: string): CommandSpec | undefined;
export declare function commandHelp(name: string): string | undefined;
export declare function parseArgs(argv: string[]): ParseResult;
export declare function flagString(args: ParsedArgs, name: string): string | undefined;
export declare function flagBool(args: ParsedArgs, name: string): boolean;
