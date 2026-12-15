import { type ParsedArgs } from "../args.ts";
import type { CommandContext } from "../types.ts";
export interface DoctorCheck {
    name: string;
    ok: boolean;
    detail: string;
    fix: string;
}
export declare function run(ctx: CommandContext, args: ParsedArgs): Promise<number>;
