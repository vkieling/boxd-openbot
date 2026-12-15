import { type ParsedArgs } from "../args.ts";
import { type CommandContext } from "../types.ts";
/** Injectable environment hooks for tests. */
export declare const deps: {
    hostname: () => string;
};
/** Allowlist that blocks OpenBot but keeps boxd reachable. */
export declare const BOXD_ONLY: readonly ["boxd.sh", "*.boxd.sh"];
/** BOXD_ONLY plus the host of BOXD_BASE_URL / BOXD_API_URL when set. */
export declare function boxdOnlyEgress(env: NodeJS.ProcessEnv): string[];
/** One root exec script that moves the copied OpenBot identity files aside. */
export declare function reidentifyCleanupScript(src: string): string;
export declare function run(ctx: CommandContext, args: ParsedArgs): Promise<number>;
