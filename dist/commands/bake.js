import { errorMessage, isValidMachineName, OPENBOT_STATUS_COMMAND, parseStatus, } from "../openbot.js";
export async function run(ctx, args) {
    const { out, err } = ctx.output;
    const dry = (line) => out(`[dry-run] ${line}`);
    const step = (message) => out(`\n==> ${message}`);
    const warn = (message) => err(`boxd-openbot: warning: ${message}`);
    const fail = (message) => {
        err(`boxd-openbot: ${message}`);
        return 1;
    };
    const usage = "usage: boxd-openbot bake NAME SNAP";
    const name = args.positionals[0];
    const snap = args.positionals[1];
    if (name === undefined || snap === undefined || name === "" || snap === "") {
        err("boxd-openbot: usage: boxd-openbot bake NAME SNAP");
        err(usage);
        return 2;
    }
    if (args.positionals.length > 2) {
        err(`boxd-openbot: unexpected argument for bake: ${args.positionals[2] ?? ""}`);
        err(usage);
        return 2;
    }
    if (!isValidMachineName(name)) {
        return fail(`invalid machine name '${name}' (use letters, digits, '.', '_' or '-', not starting with '-')`);
    }
    if (!isValidMachineName(snap)) {
        return fail(`invalid snapshot name '${snap}' (use letters, digits, '.', '_' or '-', not starting with '-')`);
    }
    if (ctx.dryRun) {
        dry(`boxd machine exec ${name} -- '${OPENBOT_STATUS_COMMAND}'`);
        dry(`boxd snapshots save ${name} ${snap} --json`);
        out("# bake reads 'sudo openbot status', warns if the server is signed in, then saves the snapshot.");
        return 0;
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
        return fail(`could not get machine ${name}: ${errorMessage(error)}`);
    }
    step(`Checking OpenBot on ${name}`);
    let statusOut = "";
    try {
        const result = await api.exec(machine.id, OPENBOT_STATUS_COMMAND);
        if (result.exitCode !== 0) {
            const detail = `${result.stdout}${result.stderr}`.trim();
            if (detail) {
                for (const line of detail.split("\n")) {
                    err(line);
                }
            }
            return fail(`could not read 'openbot status' on ${name}; is OpenBot installed and running? (try: boxd-openbot status ${name})`);
        }
        statusOut = result.stdout;
    }
    catch {
        return fail(`could not read 'openbot status' on ${name}; is OpenBot installed and running? (try: boxd-openbot status ${name})`);
    }
    if (statusOut) {
        for (const line of statusOut.replace(/\n+$/, "").split("\n")) {
            out(line);
        }
    }
    warn("a boxd snapshot captures this server's memory and disk right now: OpenBot data, agent workspaces and anything else on the VM.");
    const parsed = parseStatus(statusOut);
    if (parsed.signedIn) {
        warn(`${name} is SIGNED IN to an OpenBot account. Snapshot '${snap}' will copy that identity to every machine created from it. Bake a fresh, not-yet-signed-in server for a reusable template.`);
    }
    else {
        out(`${name} is not signed in to an OpenBot account: a good state for a reusable template.`);
    }
    step(`Saving snapshot ${snap} from ${name}`);
    try {
        await api.createSnapshot(machine.id, snap);
    }
    catch (error) {
        return fail(`boxd snapshots save failed for ${name} -> ${snap}: ${errorMessage(error)}`);
    }
    out("");
    out(`Snapshot ${snap} saved. Create a server from it with:`);
    out(`  boxd-openbot create <name> --from-snapshot ${snap}`);
    return 0;
}
//# sourceMappingURL=bake.js.map