export type MachineStatus = "running" | "starting" | "stopped" | "standby" | "hibernated" | "destroying" | "destroyed" | "failed" | string;
export interface MachineInfo {
    id: string;
    name: string;
    status: MachineStatus;
    region: string | null;
    vcpu: number | null;
    memoryBytes: number | null;
    labels: Record<string, string>;
    /** Public HTTPS URL, e.g. https://name.boxd.sh */
    url: string;
    /** SSH alias the boxd CLI keeps in ~/.ssh/config, e.g. name.boxd */
    sshAlias: string;
    deleteAt: Date | null;
    /** "standalone", "fork/<name>" or "snapshot/<name>" when known */
    source: string | null;
}
export interface CreateMachineParams {
    name: string;
    /** One of the boxd sizes; omitted = org default. Ignored with fromSnapshot. */
    size?: MachineSize;
    fromSnapshot?: string;
    labels: Record<string, string>;
    /** Seconds from now; mutually exclusive with deleteAfterCron */
    deleteAfterSeconds?: number;
    deleteAfterCron?: string;
}
export interface ForkMachineParams {
    name: string;
    labels?: Record<string, string>;
    deleteAfterSeconds?: number;
}
/** Write-only secret metadata; values never leave the server. */
export interface SecretInfo {
    name: string;
    scope?: string;
    domains?: string[];
    boundMachines?: number;
    replaceIn?: string[];
}
export interface MachineLimitInfo {
    maxVms: number;
    vmCount: number;
    orgName?: string;
    isOwner?: boolean;
}
export interface ExecOptions {
    timeoutMs?: number;
    /** Sent on stdin, then stdin is closed. Never placed in argv or env. */
    stdin?: string;
}
export interface ExecOutput {
    stdout: string;
    stderr: string;
    exitCode: number;
}
export interface BoxdApi {
    createMachine(params: CreateMachineParams): Promise<MachineInfo>;
    waitUntilReady(id: string, timeoutMs: number): Promise<MachineInfo>;
    /** Accepts a machine id or name. Throws NotFound (see isNotFound) when missing. */
    getMachine(idOrName: string): Promise<MachineInfo>;
    listMachines(labels: Record<string, string>): Promise<MachineInfo[]>;
    deleteMachine(id: string): Promise<void>;
    forkMachine(id: string, params: ForkMachineParams): Promise<MachineInfo>;
    /** Runs `bash -lc <command>` in the machine as user boxd. */
    exec(id: string, command: string, opts?: ExecOptions): Promise<ExecOutput>;
    createCheckpoint(id: string, name: string): Promise<void>;
    createSnapshot(machineId: string, name: string): Promise<void>;
    /** 0 disables. */
    setIdleTimeouts(id: string, t: {
        suspendSeconds: number;
        hibernateSeconds: number;
    }): Promise<void>;
    /** Current egress allowlist; [] means unrestricted. */
    getEgressAllow(id: string): Promise<string[]>;
    /**
     * Replace the egress allowlist. [] clears it (unrestricted), ["none"] blocks
     * everything. Forks inherit it. Takes effect within a second.
     */
    setEgressAllow(id: string, entries: string[]): Promise<string[]>;
    /** Account-wide secrets (names and scopes only; values are write-only). */
    listSecrets(): Promise<SecretInfo[]>;
    /** The org's machine limit and current count; may fail from a machine token. */
    getMachineLimit(): Promise<MachineLimitInfo>;
    close(): Promise<void>;
}
export declare const SIZES: {
    readonly "1x4": {
        readonly vcpu: 1;
        readonly memory: "4G";
    };
    readonly "2x8": {
        readonly vcpu: 2;
        readonly memory: "8G";
    };
    readonly "4x16": {
        readonly vcpu: 4;
        readonly memory: "16G";
    };
    readonly "8x32": {
        readonly vcpu: 8;
        readonly memory: "32G";
    };
};
export type MachineSize = keyof typeof SIZES;
/** Where every command writes. Tests capture it; the CLI binds it to process streams. */
export interface Output {
    out(line: string): void;
    err(line: string): void;
}
export interface CommandContext {
    /** Lazily created so --help and --dry-run need no credentials. */
    boxd(): Promise<BoxdApi>;
    output: Output;
    dryRun: boolean;
    json: boolean;
    env: NodeJS.ProcessEnv;
    /** Reads a local file (claim files); injectable for tests. */
    readFile(path: string): Promise<string>;
    /** true when stdin is a TTY (confirmation prompts allowed). */
    interactive: boolean;
    confirm(question: string): Promise<boolean>;
}
/** Labels every machine this tool creates carries. */
export declare const LABELS: {
    readonly app: "openbot";
    readonly "created-by": "boxd-openbot";
};
export declare const OPENBOT_INSTALL_URL = "https://raw.githubusercontent.com/nightly-labs/openbot/main/scripts/install-server.sh";
