import { flagBool, flagString } from "../args.js";
import { displayUrl, errorMessage, installCommand, isValidMachineName, isValidServerName, isValidSnapshotRef, OPENBOT_STATUS_COMMAND, PROBE_OPENBOT_COMMAND, parseDuration, parseStatus, readClaim, redact, } from "../openbot.js";
import { LABELS, SIZES, } from "../types.js";
import { enableCloneForMachine, printEnableCloneDryRun, } from "./enable-clone.js";
const SIZE_NAMES = Object.keys(SIZES);
function isDeadStatus(status) {
    return (status === "failed" || status === "destroyed" || status === "destroying");
}
export async function run(ctx, args) {
    const { out, err } = ctx.output;
    const dry = (line) => out(`[dry-run] ${line}`);
    const step = (message) => out(`\n==> ${message}`);
    const usage = "usage: boxd-openbot create NAME [options]";
    let claim;
    const fail = (message) => {
        err(`boxd-openbot: ${redact(message, claim)}`);
        return 1;
    };
    const usageError = (message) => {
        err(`boxd-openbot: ${message}`);
        err(usage);
        return 2;
    };
    const name = args.positionals[0];
    if (name === undefined || name === "") {
        return usageError("create needs a machine name (try 'boxd-openbot create --help')");
    }
    if (args.positionals.length > 1) {
        return usageError(`unexpected argument for create: ${args.positionals[1] ?? ""}`);
    }
    if (!isValidMachineName(name)) {
        return fail(`invalid machine name '${name}' (use letters, digits, '.', '_' or '-', not starting with '-')`);
    }
    const claimFile = flagString(args, "claim-file");
    const claimEnv = flagString(args, "claim-env");
    const hasClaim = claimFile !== undefined || claimEnv !== undefined;
    if (claimFile !== undefined && claimEnv !== undefined) {
        return fail("use only one of --claim-file and --claim-env");
    }
    if (claimFile === "") {
        return fail("--claim-file needs a path");
    }
    if (claimEnv === "") {
        return fail("--claim-env needs an environment variable name");
    }
    const snap = flagString(args, "from-snapshot");
    const sizeGiven = args.flags.size !== undefined;
    const size = flagString(args, "size") ?? "2x8";
    if (sizeGiven && size === "") {
        return fail("--size needs a value (1x4, 2x8, 4x16 or 8x32)");
    }
    if (sizeGiven && snap !== undefined) {
        return fail("--size cannot be combined with --from-snapshot (a snapshot restore keeps its source's size)");
    }
    if (!SIZE_NAMES.includes(size)) {
        return fail(`unsupported --size '${size}' (supported: 1x4, 2x8, 4x16, 8x32)`);
    }
    if (snap !== undefined) {
        if (snap === "") {
            return fail("--from-snapshot needs a snapshot name, name@version, or id");
        }
        if (!isValidSnapshotRef(snap)) {
            return fail(`invalid snapshot reference '${snap}' (use a snapshot name, name@version, or id)`);
        }
    }
    const alwaysOn = flagBool(args, "always-on");
    const noCheckpoint = flagBool(args, "no-checkpoint");
    const withClone = flagBool(args, "with-clone");
    const deleteAfterRaw = flagString(args, "delete-after");
    let deleteAfterSeconds;
    let deleteAfterCron;
    if (deleteAfterRaw !== undefined) {
        if (deleteAfterRaw === "") {
            return fail("--delete-after needs a non-empty duration or cron expression");
        }
        try {
            const parsed = parseDuration(deleteAfterRaw);
            if (typeof parsed === "number") {
                deleteAfterSeconds = parsed;
            }
            else {
                deleteAfterCron = parsed;
            }
        }
        catch (error) {
            return fail(errorMessage(error));
        }
    }
    const obName = isValidServerName(name) ? name : undefined;
    const machineSize = size;
    const printNextSteps = (mode, signedIn) => {
        out("");
        if (mode === "dry-run") {
            out("After a real run:");
        }
        if (signedIn) {
            if (hasClaim) {
                out(`OpenBot is installed and signed in with the claim on ${name}.`);
            }
            else {
                out(`OpenBot is installed and signed in on ${name}.`);
            }
            if (obName !== undefined) {
                out(`It should appear in the OpenBot desktop app's server list as '${obName}'.`);
            }
            else {
                out("It should appear in the OpenBot desktop app's server list as 'OpenBot'.");
            }
            out(`Check on the VM:  ssh ${name}.boxd   (then: sudo openbot status)`);
        }
        else {
            if (mode === "dry-run") {
                out(`OpenBot will be installed on ${name}, not signed in yet.`);
            }
            else {
                out(`OpenBot is installed on ${name} but not signed in yet.`);
            }
            out("Sign in:");
            out(`  1. ssh ${name}.boxd`);
            if (obName !== undefined) {
                out(`  2. sudo openbot login --name ${obName}`);
            }
            else {
                out("  2. sudo openbot login");
                out(`     (server name defaults to "OpenBot" because '${name}' is not a 6-32 character`);
                out("      OpenBot server name; rename later with: sudo openbot name <name>)");
            }
            out("  Sign-in emails a one-time code, so it needs an interactive terminal.");
            out("  No terminal? Create a one-time claim in the OpenBot desktop app");
            out("  (Add server -> Other options -> New server on another computer) and pass it");
            out("  next time with --claim-file PATH or --claim-env VAR.");
        }
        out("");
        out("Useful commands:");
        out(`  boxd-openbot status ${name}`);
        out(`  boxd-openbot logs ${name}`);
        out(`  boxd-openbot bake ${name} <snap>    # save a reusable snapshot template`);
        out(`  boxd-openbot fork ${name} <new>     # copy this machine`);
        out(`  boxd-openbot destroy ${name}`);
        out("");
        if (alwaysOn) {
            out(`Always-on: auto-suspend and auto-hibernate are both disabled (0), so ${name} never`);
            out("sleeps. Cost trade-off: the VM bills for as long as it exists, with none of the");
            out("idle-hibernation savings boxd would otherwise give you. Destroy it when done.");
        }
        else {
            out(`Idle sleep is at the boxd defaults. boxd may suspend or hibernate ${name} when it`);
            out("sees no network traffic, and a hibernated machine wakes only on a new boxd / HTTPS");
            out("/ SSH connection, not on its own outbound traffic. Use --always-on (or set");
            out("'auto-suspend.timeout' and 'auto-hibernate.timeout' to 0 with boxd machine config");
            out("set) if OpenBot must stay reachable.");
        }
        if (deleteAfterRaw !== undefined) {
            out("");
            out(`Delete-after: boxd will destroy ${name} at '${deleteAfterRaw}' (wall clock).`);
        }
        if (mode === "dry-run") {
            out("");
            out("(dry-run: none of the commands above were executed)");
        }
    };
    if (ctx.dryRun) {
        if (hasClaim) {
            try {
                await readClaim(ctx, { file: claimFile, envVar: claimEnv });
            }
            catch (error) {
                return fail(errorMessage(error));
            }
        }
        const labelArgs = `--label app=${LABELS.app} --label created-by=${LABELS["created-by"]}`;
        let newLine = `boxd machine new ${name}`;
        if (snap !== undefined) {
            newLine += ` --from-snapshot ${snap}`;
        }
        else {
            newLine += ` --vcpu ${SIZES[machineSize].vcpu} --memory ${SIZES[machineSize].memory}`;
        }
        newLine += ` ${labelArgs}`;
        if (deleteAfterRaw !== undefined) {
            newLine += ` --delete-after '${deleteAfterRaw}'`;
        }
        newLine += " --json";
        dry(newLine);
        dry(`boxd machine get ${name} --json    # poll until "status" is "running" (120s timeout)`);
        if (alwaysOn) {
            dry(`boxd machine config set ${name} auto-suspend.timeout 0 --json`);
            dry(`boxd machine config set ${name} auto-hibernate.timeout 0 --json`);
        }
        dry(`boxd machine exec ${name} -- '${PROBE_OPENBOT_COMMAND}'`);
        if (snap !== undefined && !hasClaim) {
            out('# If the snapshot already contains OpenBot (the probe prints "yes"), the next commands are skipped.');
        }
        if (!noCheckpoint) {
            dry(`boxd machine checkpoint save ${name} pre-openbot --json`);
        }
        if (hasClaim) {
            const remote = installCommand({ withClaim: true, name: obName });
            dry(`printf 'OPENBOT_CLAIM=<redacted>\\n' | boxd machine exec ${name} -- '${remote}'`);
        }
        else {
            const remote = installCommand({ withClaim: false });
            dry(`boxd machine exec ${name} -- '${remote}'`);
        }
        dry(`boxd machine exec ${name} -- '${OPENBOT_STATUS_COMMAND}'`);
        if (!noCheckpoint) {
            dry(`boxd machine checkpoint save ${name} openbot-installed --json`);
        }
        if (withClone) {
            printEnableCloneDryRun(dry, name);
        }
        printNextSteps("dry-run", hasClaim);
        return 0;
    }
    if (hasClaim) {
        try {
            claim = await readClaim(ctx, { file: claimFile, envVar: claimEnv });
        }
        catch (error) {
            return fail(errorMessage(error));
        }
        if (!claim) {
            return fail("no claim was read; refusing to continue with an empty claim");
        }
    }
    const emitExec = (result) => {
        const stdout = redact(result.stdout, claim).replace(/\n+$/, "");
        if (stdout) {
            for (const line of stdout.split("\n")) {
                out(line);
            }
        }
        const stderr = redact(result.stderr, claim).replace(/\n+$/, "");
        if (stderr) {
            for (const line of stderr.split("\n")) {
                err(line);
            }
        }
    };
    let api;
    try {
        api = await ctx.boxd();
    }
    catch (error) {
        return fail(errorMessage(error));
    }
    step(`Creating machine ${name}`);
    let machine;
    try {
        machine = await api.createMachine({
            name,
            ...(snap !== undefined ? { fromSnapshot: snap } : { size: machineSize }),
            labels: { ...LABELS },
            ...(deleteAfterSeconds !== undefined ? { deleteAfterSeconds } : {}),
            ...(deleteAfterCron !== undefined ? { deleteAfterCron } : {}),
        });
    }
    catch (error) {
        return fail(`boxd machine new failed for ${name}${snap !== undefined ? ` (snapshot ${snap})` : ""}: ${errorMessage(error)}`);
    }
    let ready;
    try {
        ready = await api.waitUntilReady(machine.id, 120_000);
    }
    catch (error) {
        let deleted = false;
        try {
            await api.deleteMachine(machine.id);
            deleted = true;
        }
        catch {
            deleted = false;
        }
        err(`boxd-openbot: ${redact(`machine ${name} did not become ready within 120s: ${errorMessage(error)}`, claim)}`);
        if (deleted) {
            err(`boxd-openbot: removed machine ${name} because it never became ready.`);
        }
        else {
            err(`boxd-openbot: could not remove ${name} automatically; destroy it with: boxd-openbot destroy ${name}`);
        }
        return 1;
    }
    if (ready !== undefined) {
        machine = ready;
    }
    if (isDeadStatus(String(machine.status))) {
        let deleted = false;
        try {
            await api.deleteMachine(machine.id);
            deleted = true;
        }
        catch {
            deleted = false;
        }
        err(`boxd-openbot: machine ${name} entered state '${machine.status}' before it became ready.`);
        if (deleted) {
            err(`boxd-openbot: removed machine ${name} because it never became ready.`);
        }
        else {
            err(`boxd-openbot: could not remove ${name} automatically; destroy it with: boxd-openbot destroy ${name}`);
        }
        return 1;
    }
    const afterCreateFailure = (message, options) => {
        if (options?.installFailed) {
            err("");
        }
        err(`boxd-openbot: ${redact(message, claim)}`);
        const url = machine.url ? ` at ${displayUrl(machine.url)}` : "";
        err(`  The machine ${name} (${machine.id}) still exists${url}.`);
        if (options?.installFailed) {
            err(options.rollback
                ? "  The machine is still running and has a 'pre-openbot' checkpoint."
                : "  The machine is still running.");
        }
        if (options?.rollback) {
            err(`  Roll back:     boxd machine checkpoint restore ${name} pre-openbot -y`);
        }
        err(`  Inspect logs:  boxd-openbot logs ${name}`);
        err(`  Destroy it:    boxd-openbot destroy ${name}`);
        return 1;
    };
    if (alwaysOn) {
        step("Disabling idle sleep (--always-on)");
        try {
            await api.setIdleTimeouts(machine.id, {
                suspendSeconds: 0,
                hibernateSeconds: 0,
            });
        }
        catch (error) {
            return afterCreateFailure(`could not set auto-suspend.timeout and auto-hibernate.timeout to 0 on ${name}: ${errorMessage(error)}`);
        }
        out("auto-suspend.timeout=0, auto-hibernate.timeout=0 (always-on; see the cost note below)");
    }
    step("Checking whether OpenBot is already installed");
    let hasOpenbot = false;
    try {
        const probe = await api.exec(machine.id, PROBE_OPENBOT_COMMAND);
        if (probe.exitCode !== 0) {
            throw new Error(`probe exited with code ${probe.exitCode}`);
        }
        hasOpenbot = probe.stdout.replace(/\s+/g, "") === "yes";
    }
    catch (error) {
        return afterCreateFailure(`could not probe ${name} for OpenBot: ${errorMessage(error)}`);
    }
    let parsedStatus = { signedIn: false };
    const verifyOpenbot = async () => {
        try {
            const verify = await api.exec(machine.id, OPENBOT_STATUS_COMMAND);
            if (verify.exitCode !== 0) {
                return new Error(`exit code ${verify.exitCode}`);
            }
            emitExec(verify);
            return parseStatus(verify.stdout);
        }
        catch (error) {
            return new Error(errorMessage(error));
        }
    };
    if (hasOpenbot && !hasClaim) {
        out("OpenBot is already installed in this image; skipping the install (and the pre-openbot checkpoint).");
        step("Verifying OpenBot");
        const verified = await verifyOpenbot();
        if (verified instanceof Error) {
            return afterCreateFailure(`'sudo openbot status' failed on ${name} (try: boxd-openbot logs ${name})`);
        }
        parsedStatus = verified;
        if (!noCheckpoint) {
            step("Saving checkpoint openbot-installed");
            try {
                await api.createCheckpoint(machine.id, "openbot-installed");
            }
            catch (error) {
                return afterCreateFailure(`could not save checkpoint 'openbot-installed' on ${name}: ${errorMessage(error)}`);
            }
        }
    }
    else {
        if (!noCheckpoint) {
            step("Saving checkpoint pre-openbot");
            try {
                await api.createCheckpoint(machine.id, "pre-openbot");
            }
            catch (error) {
                return afterCreateFailure(`could not save checkpoint 'pre-openbot' on ${name}: ${errorMessage(error)}`);
            }
        }
        step("Installing OpenBot");
        const remote = installCommand({
            withClaim: hasClaim,
            name: hasClaim ? obName : undefined,
        });
        let installResult;
        try {
            installResult = await api.exec(machine.id, remote, hasClaim ? { stdin: `OPENBOT_CLAIM=${claim}\n` } : undefined);
        }
        catch (error) {
            return afterCreateFailure(`OpenBot install failed on ${name}: ${errorMessage(error)}`, { installFailed: true, rollback: !noCheckpoint });
        }
        emitExec(installResult);
        if (installResult.exitCode !== 0) {
            return afterCreateFailure(`OpenBot install failed on ${name}.`, {
                installFailed: true,
                rollback: !noCheckpoint,
            });
        }
        step("Verifying OpenBot");
        const verified = await verifyOpenbot();
        if (verified instanceof Error) {
            return afterCreateFailure(`OpenBot was installed on ${name} but 'sudo openbot status' failed (try: boxd-openbot logs ${name})`, { rollback: !noCheckpoint });
        }
        parsedStatus = verified;
        if (!noCheckpoint) {
            step("Saving checkpoint openbot-installed");
            try {
                await api.createCheckpoint(machine.id, "openbot-installed");
            }
            catch (error) {
                return afterCreateFailure(`could not save checkpoint 'openbot-installed' on ${name}: ${errorMessage(error)}`);
            }
        }
    }
    let cloneOk = true;
    if (withClone) {
        const cloneResult = await enableCloneForMachine(ctx, api, machine, {});
        cloneOk = cloneResult.ok;
    }
    out("");
    out(`Machine ${name} is ready${machine.url ? ` at ${displayUrl(machine.url)}` : ""}.`);
    printNextSteps("real", parsedStatus.signedIn);
    return cloneOk ? 0 : 1;
}
//# sourceMappingURL=create.js.map