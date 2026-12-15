import { type BoxdApi, type CommandContext, type MachineInfo } from "./types.ts";
/** Command run inside the VM to check whether `openbot` is on PATH. */
export declare const PROBE_OPENBOT_COMMAND = "command -v openbot >/dev/null 2>&1 && echo yes || echo no";
/** Command run inside the VM to verify the installation. */
export declare const OPENBOT_STATUS_COMMAND = "sudo openbot status";
/** Restart OpenBot with its current (restored) network egress. */
export declare const RESTART_OPENBOT_COMMAND = "sudo systemctl restart openbot";
/**
 * True when `openbot status` explicitly shows the server is signed out and
 * unconfigured, with no loading/error state in those lines. OpenBot's account
 * connection is still settling while either line says loading or error, and a
 * one-time claim sent then is refused.
 */
export declare function isReadyForClaimOutput(stdout: string): boolean;
export interface WaitUntilReadyForClaimOptions {
    timeoutMs?: number;
    intervalMs?: number;
    stableCount?: number;
    sleep?: (ms: number) => Promise<void>;
}
/** Mutable default sleep so tests can make polling instant. */
export declare const waitDeps: {
    sleep: (ms: number) => Promise<void>;
};
/**
 * Poll `sudo openbot status` on a machine until it shows signed out and
 * unconfigured for `stableCount` consecutive polls, or `timeoutMs` elapses.
 * Returns true when the server is ready for a one-time claim.
 */
export declare function waitUntilReadyForClaim(api: BoxdApi, id: string, options?: WaitUntilReadyForClaimOptions): Promise<boolean>;
/**
 * OpenBot server names are 6 to 32 characters, start and end alphanumeric,
 * and contain only letters, digits, '.', '_' or '-'.
 */
export declare function isValidServerName(name: string): boolean;
export declare function isValidMachineName(name: string): boolean;
export declare function isValidSnapshotRef(ref: string): boolean;
export interface InstallCommandOptions {
    withClaim?: boolean;
    name?: string;
    displaySize?: string;
}
/**
 * Build the remote bash command that installs OpenBot inside the machine.
 *
 * With a claim, the command consumes the first stdin line (`OPENBOT_CLAIM=...`,
 * fed by boxd exec's stdin) and prepends it to the downloaded installer before
 * piping both into `sudo bash -s`. The claim never appears in this string and
 * never travels in argv or the environment.
 */
export declare function installCommand(options: InstallCommandOptions): string;
export interface ClaimSource {
    file?: string;
    envVar?: string;
}
/**
 * Read a one-time OpenBot claim from a file (first line) or an environment
 * variable. The claim is trimmed, validated as a single [A-Za-z0-9_-] token,
 * and never included in error messages.
 */
export declare function readClaim(ctx: CommandContext, source: ClaimSource): Promise<string>;
export declare function errorMessage(error: unknown): string;
/** Replace every occurrence of secret in text with `<redacted>`. */
export declare function redact(text: string, secret: string | undefined): string;
export interface OpenbotStatus {
    version?: string;
    account?: string;
    server?: string;
    signedIn: boolean;
}
/**
 * Parse the output of `openbot status`, e.g.:
 *
 *   OpenBot 0.89.0
 *   Account: user@example.com
 *   Server: boxd-kind-foam (online)
 *   Memory: 3045 MiB free of 3544 MiB (ok)
 *   Turns at the same time: at most 2
 */
export declare function parseStatus(stdout: string): OpenbotStatus;
/**
 * Remote command that lists loaded OpenBot systemd units, falling back to
 * `openbot.service` when detection finds nothing.
 */
export declare function detectUnitsCommand(): string;
/**
 * Turn a delete-after value into seconds or a cron expression:
 * `3600`, `90m`, `2h`, `7d` -> seconds; a cron string with spaces -> cron.
 */
export declare function parseDuration(input: string): number | string;
/** Format vCPU/memory as a boxd size like `2x8` (or `-` when unknown). */
export declare function formatSize(vcpu: number | null | undefined, memoryBytes: number | null | undefined): string;
export declare function machineSize(machine: MachineInfo): string;
export declare function displayUrl(url: string | null | undefined): string;
export declare function formatDeleteAfter(machine: MachineInfo): string;
export declare function machineToJson(machine: MachineInfo): Record<string, unknown>;
