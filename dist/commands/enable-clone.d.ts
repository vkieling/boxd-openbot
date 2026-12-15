import { type ParsedArgs } from "../args.ts";
import type { BoxdApi, CommandContext, MachineInfo } from "../types.ts";
export declare const CLONE_SECRET_NAME = "OPENBOT_BOXD_API_KEY";
export declare const EGRESS_CA_PATH = "/usr/local/share/ca-certificates/boxd-egress.crt";
export declare const DROPIN_PATH = "/etc/systemd/system/openbot.service.d/boxd-key.conf";
export declare const DEFAULT_CLONE_REF = "main";
export declare const CLONE_TARBALL_BASE = "https://github.com/vkieling/boxd-openbot/archive";
export declare function cloneTarballUrl(ref: string): string;
export declare function isValidCloneRef(ref: string): boolean;
/** One-line fix used by doctor for creating the key and secret once. */
export declare function createKeySecretFix(name: string): string;
export declare function enableCloneFix(name: string): string;
/** Remote command that installs the CLI and copies the packaged skill as openbot. */
export declare function enableCloneInstallCommand(ref: string): string;
export declare function printOneTimeSecretInstructions(out: (line: string) => void, name: string): void;
/** Print every enable-clone step without calling boxd. */
export declare function printEnableCloneDryRun(dry: (line: string) => void, name: string, ref?: string): void;
export interface EnableCloneResult {
    ok: boolean;
    reason?: "install-failed" | "missing-secret" | "missing-placeholder" | "dropin-failed" | "restart-failed";
}
/**
 * Apply the agent-clone setup to an existing machine: install the CLI and
 * skill for openbot, read the secret placeholder from the exec environment,
 * write the OpenBot service drop-in when needed, and restart OpenBot only
 * when the drop-in changed. Shared by `enable-clone` and `create --with-clone`.
 */
export declare function enableCloneForMachine(ctx: CommandContext, api: BoxdApi, machine: MachineInfo, options?: {
    ref?: string;
}): Promise<EnableCloneResult>;
export declare function run(ctx: CommandContext, args: ParsedArgs): Promise<number>;
