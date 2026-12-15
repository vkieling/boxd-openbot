import { flagBool } from "../args.js";
import { errorMessage, isValidMachineName } from "../openbot.js";
export async function run(ctx, args) {
    const { out, err } = ctx.output;
    const dry = (line) => out(`[dry-run] ${line}`);
    const fail = (message) => {
        err(`boxd-openbot: ${message}`);
        return 1;
    };
    const usage = "usage: boxd-openbot destroy NAME [-y]";
    const usageError = (message) => {
        err(`boxd-openbot: ${message}`);
        err(usage);
        return 2;
    };
    const name = args.positionals[0];
    if (name === undefined || name === "") {
        return usageError("destroy needs a machine name");
    }
    if (args.positionals.length > 1) {
        return usageError(`unexpected argument for destroy: ${args.positionals[1] ?? ""}`);
    }
    if (!isValidMachineName(name)) {
        return fail(`invalid machine name '${name}' (use letters, digits, '.', '_' or '-', not starting with '-')`);
    }
    const assumeYes = flagBool(args, "yes") || flagBool(args, "y");
    if (ctx.dryRun) {
        dry(`boxd machine remove ${name} -y --json`);
        return 0;
    }
    if (!assumeYes) {
        if (!ctx.interactive) {
            return fail(`refusing to destroy ${name} without -y (stdin is not a terminal)`);
        }
        const confirmed = await ctx.confirm(`Destroy machine ${name} and everything on it? This cannot be undone. [y/N] `);
        if (!confirmed) {
            out("Aborted.");
            return 0;
        }
    }
    let api;
    try {
        api = await ctx.boxd();
    }
    catch (error) {
        return fail(errorMessage(error));
    }
    let machine;
    try {
        machine = await api.getMachine(name);
    }
    catch (error) {
        return fail(`failed to remove ${name}: ${errorMessage(error)}`);
    }
    out(`\n==> Destroying ${name}`);
    try {
        await api.deleteMachine(machine.id);
    }
    catch (error) {
        return fail(`failed to remove ${name}: ${errorMessage(error)}`);
    }
    out(`Machine ${name} destroyed.`);
    return 0;
}
//# sourceMappingURL=destroy.js.map