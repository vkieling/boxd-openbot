import { type ParsedArgs } from "../args.ts";
import { type OpenbotStatus, type WaitUntilReadyForClaimOptions } from "../openbot.ts";
import type { BoxdApi, CommandContext, ExecOutput, MachineInfo } from "../types.ts";
export interface SignInWithClaimOptions {
    wait?: WaitUntilReadyForClaimOptions;
}
export type SignInWithClaimResult = {
    ok: true;
    status: ExecOutput;
    verified: OpenbotStatus;
} | {
    ok: false;
    reason: "not-ready" | "login-failed" | "verify-failed" | "exec-error";
    message: string;
    status?: ExecOutput;
};
/**
 * Shared claim sign-in path for `signin` and `fork --reidentify`: wait until
 * the server is ready for a claim, send the one-time claim only on stdin to
 * `openbot login --claim`, redact its output, then verify `openbot status`.
 */
export declare function signInWithClaim(ctx: CommandContext, api: BoxdApi, machine: MachineInfo, claim: string, options?: SignInWithClaimOptions): Promise<SignInWithClaimResult>;
export declare function run(ctx: CommandContext, args: ParsedArgs): Promise<number>;
