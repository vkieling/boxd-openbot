import { flagBool, flagString } from "../args.js";
import { displayUrl, errorMessage, isValidMachineName, isValidServerName, OPENBOT_STATUS_COMMAND, parseDuration, parseStatus, readClaim, redact, } from "../openbot.js";
import { LABELS, } from "../types.js";
export async function run(ctx, args) {
    const { out, err } = ctx.output;
    const dry = (line) => out(`[dry-run] ${line}`);
    const step = (message) => out(`\n==> ${message}`);
    let claim;
    const fail = (message) => {
        err(`boxd-openbot: ${redact(message, claim)}`);
        return 1;
    };
    const usage = "usage: boxd-openbot fork SRC NEW [--delete-after DUR] [--claim-file PATH | --claim-env VAR] [--force]";
    const usageError = (message) => {
        err(`boxd-openbot: ${message}`);
        err(usage);
        return 2;
    };
    const src = args.positionals[0];
    const newName = args.positionals[1];
    if (src === undefined ||
        newName === undefined ||
        src === "" ||
        newName === "") {
        return usageError("fork needs a source and a new machine name");
    }
    if (args.positionals.length > 2) {
        return usageError(`unexpected argument for fork: ${args.positionals[2] ?? ""}`);
    }
    for (const [value, what] of [
        [src, "source machine name"],
        [newName, "new machine name"],
    ]) {
        if (!isValidMachineName(value)) {
            return fail(`invalid ${what} '${value}' (use letters, digits, '.', '_' or '-', not starting with '-')`);
        }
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
    const force = flagBool(args, "force");
    const deleteAfterRaw = flagString(args, "delete-after");
    let deleteAfterSeconds;
    if (deleteAfterRaw !== undefined) {
        if (deleteAfterRaw === "") {
            return fail("--delete-after needs a duration (e.g. 2h, 7d)");
        }
        try {
            const parsed = parseDuration(deleteAfterRaw);
            if (typeof parsed !== "number") {
                return fail("--delete-after for fork needs a duration (e.g. 2h, 7d), not a cron expression");
            }
            deleteAfterSeconds = parsed;
        }
        catch (error) {
            return fail(errorMessage(error));
        }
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
    const obName = isValidServerName(newName) ? newName : undefined;
    const claimLoginCommand = `sudo -u openbot -H openbot login --claim${obName !== undefined ? ` --name ${obName}` : ""}`;
    const warnIdentity = () => {
        err(`boxd-openbot: warning: a fork copies the machine's memory and disk, including the OpenBot server's sign-in and data. ${src} and ${newName} share the same OpenBot server identity (both are signed in as the same server).`);
        err(`boxd-openbot: warning: prefer forking a server that is not signed in yet, or run \`sudo openbot logout\` in the fork (ssh ${newName}.boxd) before signing in separately. OpenBot refuses a claim on a server that is signed in already.`);
    };
    const refuseSignedIn = (status) => {
        const account = status.account ? ` as ${status.account}` : "";
        err(`boxd-openbot: refusing to fork ${src}: it is signed in to OpenBot${account}.`);
        err(`  Forking copies the machine's memory and disk, including the signed-in OpenBot server identity (account session + keyring), so ${src} and ${newName} would claim to be the same server.`);
        err("  Instead, bake a server that is not signed in and create a new server from the snapshot:");
        err("    boxd-openbot bake <unsigned-server> <snap>");
        err("    boxd-openbot create <name> --from-snapshot <snap>");
        err("  Or pass --force to fork anyway (the fork copies the signed-in identity).");
        return 1;
    };
    const refuseUnknown = (reason) => {
        err(`boxd-openbot: refusing to fork ${src}: could not determine whether it is signed in to OpenBot: ${redact(reason, claim)}`);
        err(`  A fork of a signed-in OpenBot server copies its identity (account session + keyring), so ${src} and ${newName} would claim to be the same server.`);
        err("  Pass --force to fork anyway (the fork copies the identity), or bake a server that is not signed in and create --from-snapshot.");
        return 1;
    };
    const printClaimRename = () => {
        if (obName === undefined) {
            out(`Server name: '${newName}' is not a 6-32 character OpenBot server name, so --name was omitted and OpenBot uses "OpenBot"; rename later with: sudo openbot name <name>`);
        }
    };
    const printUsefulCommands = () => {
        out("");
        out("Useful commands:");
        out(`  boxd-openbot status ${newName}`);
        out(`  boxd-openbot logs ${newName}`);
        out(`  boxd-openbot destroy ${newName}`);
    };
    const printUnsignedLoginSteps = () => {
        out("");
        out(`OpenBot is installed on ${newName} but not signed in yet.`);
        out("Sign in:");
        out(`  1. ssh ${newName}.boxd`);
        if (obName !== undefined) {
            out(`  2. sudo openbot login --name ${obName}`);
        }
        else {
            out("  2. sudo openbot login");
            out(`     (server name defaults to "OpenBot" because '${newName}' is not a 6-32 character`);
            out("      OpenBot server name; rename later with: sudo openbot name <name>)");
        }
        out("  Sign-in emails a one-time code, so it needs an interactive terminal.");
        out("  No terminal? Create a one-time claim in the OpenBot desktop app");
        out("  (Add server -> Other options -> New server on another computer) and pass it");
        out("  next time with --claim-file PATH or --claim-env VAR.");
    };
    if (ctx.dryRun) {
        dry(`boxd machine exec ${src} -- '${OPENBOT_STATUS_COMMAND}'    # refuse if signed in unless --force`);
        dry(`boxd machine get ${src} --json`);
        const labelArgs = `--label app=${LABELS.app} --label created-by=${LABELS["created-by"]}`;
        const deleteArg = deleteAfterRaw !== undefined ? ` --delete-after '${deleteAfterRaw}'` : "";
        dry(`boxd machine fork ${src} ${newName} ${labelArgs}${deleteArg} --json`);
        if (hasClaim) {
            dry(`printf '%s\\n' '<redacted>' | boxd machine exec ${newName} -- '${claimLoginCommand}'`);
            dry(`boxd machine exec ${newName} -- '${OPENBOT_STATUS_COMMAND}'    # verify signed in`);
            if (obName === undefined) {
                out(`# --name omitted for claim login: '${newName}' is not a 6-32 character OpenBot server name; OpenBot uses "OpenBot" (rename later with: sudo openbot name <name>)`);
            }
        }
        if (force) {
            warnIdentity();
        }
        return 0;
    }
    let api;
    try {
        api = await ctx.boxd();
    }
    catch (error) {
        return fail(errorMessage(error));
    }
    let source;
    try {
        source = await api.getMachine(src);
    }
    catch (error) {
        return fail(`could not get machine ${src}: ${errorMessage(error)}`);
    }
    let sourceStatus;
    let plainFork = false;
    let unknownReason;
    try {
        const statusResult = await api.exec(source.id, OPENBOT_STATUS_COMMAND);
        const parsed = parseStatus(statusResult.stdout);
        const hasStatus = parsed.version !== undefined ||
            parsed.account !== undefined ||
            parsed.server !== undefined ||
            parsed.signedIn;
        if (statusResult.exitCode !== 0 && !hasStatus) {
            plainFork = true;
        }
        else {
            sourceStatus = parsed;
        }
    }
    catch (error) {
        unknownReason = errorMessage(error);
    }
    let forcedIdentity = false;
    if (!plainFork) {
        if (unknownReason !== undefined) {
            if (!force) {
                return refuseUnknown(unknownReason);
            }
            forcedIdentity = true;
        }
        else if (sourceStatus?.signedIn) {
            if (!force) {
                return refuseSignedIn(sourceStatus);
            }
            forcedIdentity = true;
        }
    }
    let forked;
    try {
        forked = await api.forkMachine(source.id, {
            name: newName,
            labels: { ...LABELS },
            ...(deleteAfterSeconds !== undefined ? { deleteAfterSeconds } : {}),
        });
    }
    catch (error) {
        return fail(`could not fork ${src} to ${newName}: ${errorMessage(error)}`);
    }
    const forkedUrl = forked?.url ? ` at ${displayUrl(forked.url)}` : "";
    const failForked = (message) => {
        err(`boxd-openbot: ${redact(message, claim)}`);
        err(`  The fork ${newName} (${forked.id}) still exists; destroy it with: boxd-openbot destroy ${newName}`);
        return 1;
    };
    const emit = (result) => {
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
    if (plainFork) {
        if (hasClaim) {
            err(`boxd-openbot: warning: OpenBot is not installed on ${src}; the claim was not applied.`);
        }
        out("");
        out(`Machine ${newName} was forked from ${src}${forkedUrl}.`);
        out("OpenBot is not installed on the source, so this is a plain machine fork.");
        printUsefulCommands();
        return 0;
    }
    if (forcedIdentity) {
        warnIdentity();
        if (hasClaim) {
            err(`boxd-openbot: warning: --claim was not applied because ${src} is signed in or its OpenBot status could not be determined.`);
        }
        out("");
        out(`Machine ${newName} was forked from ${src}${forkedUrl}.`);
        printUsefulCommands();
        return 0;
    }
    out("");
    out(`Machine ${newName} was forked from ${src}${forkedUrl}.`);
    if (hasClaim) {
        step(`Signing ${newName} in with the claim`);
        let loginResult;
        try {
            loginResult = await api.exec(forked.id, claimLoginCommand, {
                stdin: `${claim}\n`,
            });
        }
        catch (error) {
            return failForked(`could not sign ${newName} in with the claim: ${errorMessage(error)}`);
        }
        emit(loginResult);
        if (loginResult.exitCode !== 0) {
            return failForked(`OpenBot claim sign-in failed on ${newName} (exit code ${loginResult.exitCode})`);
        }
        step(`Verifying OpenBot on ${newName}`);
        let verifyResult;
        try {
            verifyResult = await api.exec(forked.id, OPENBOT_STATUS_COMMAND);
        }
        catch (error) {
            return failForked(`could not verify OpenBot sign-in on ${newName}: ${errorMessage(error)}`);
        }
        emit(verifyResult);
        if (verifyResult.exitCode !== 0) {
            return failForked(`'sudo openbot status' failed on ${newName} after the claim (try: boxd-openbot logs ${newName})`);
        }
        const verified = parseStatus(verifyResult.stdout);
        if (!verified.signedIn) {
            return failForked(`OpenBot on ${newName} is not signed in after redeeming the claim`);
        }
        out("");
        out(`OpenBot is signed in on ${newName} with the claim.`);
        if (obName !== undefined) {
            out(`It should appear in the OpenBot desktop app's server list as '${obName}'.`);
        }
        else {
            out("It should appear in the OpenBot desktop app's server list as 'OpenBot'.");
            printClaimRename();
        }
        out(`Check on the VM:  ssh ${newName}.boxd   (then: sudo openbot status)`);
        printUsefulCommands();
        return 0;
    }
    printUnsignedLoginSteps();
    printUsefulCommands();
    return 0;
}
//# sourceMappingURL=fork.js.map