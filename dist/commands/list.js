import { flagBool } from "../args.js";
import { displayUrl, errorMessage, formatDeleteAfter, machineSize, machineToJson, } from "../openbot.js";
import { LABELS, } from "../types.js";
export async function run(ctx, args) {
    const { out, err } = ctx.output;
    const dry = (line) => out(`[dry-run] ${line}`);
    const fail = (message) => {
        err(`boxd-openbot: ${message}`);
        return 1;
    };
    const asJson = ctx.json || flagBool(args, "json");
    if (args.positionals.length > 0) {
        err(`boxd-openbot: unexpected argument for list: ${args.positionals[0] ?? ""}`);
        err("usage: boxd-openbot list");
        return 2;
    }
    if (ctx.dryRun) {
        dry(`boxd machine list --label app=${LABELS.app} --json`);
        return 0;
    }
    let api;
    try {
        api = await ctx.boxd();
    }
    catch (error) {
        return fail(errorMessage(error));
    }
    let machines;
    try {
        machines = await api.listMachines({ app: LABELS.app });
    }
    catch (error) {
        return fail(`boxd machine list failed: ${errorMessage(error)}`);
    }
    if (asJson) {
        out(JSON.stringify(machines.map((machine) => machineToJson(machine))));
        return 0;
    }
    if (machines.length === 0) {
        out(`No machines labeled app=${LABELS.app}.`);
        return 0;
    }
    const rows = [
        ["NAME", "STATUS", "SIZE", "URL", "DELETE-AFTER"],
        ...machines.map((machine) => [
            machine.name,
            String(machine.status),
            machineSize(machine),
            displayUrl(machine.url),
            formatDeleteAfter(machine),
        ]),
    ];
    const widths = [];
    for (const row of rows) {
        row.forEach((cell, column) => {
            widths[column] = Math.max(widths[column] ?? 0, cell.length);
        });
    }
    for (const row of rows) {
        const line = row
            .map((cell, column) => {
            const width = widths[column] ?? cell.length;
            return column === row.length - 1 ? cell : cell.padEnd(width);
        })
            .join("  ");
        out(line);
    }
    return 0;
}
//# sourceMappingURL=list.js.map