import { flagString } from "../args.js";
import { errorMessage, isValidMachineName, isValidServerName, OPENBOT_STATUS_COMMAND, parseStatus, readClaim, redact, waitUntilReadyForClaim, } from "../openbot.js";
/**
 * Shared claim sign-in path for `signin` and `fork --reidentify`: wait until
 * the server is ready for a claim, send the one-time claim only on stdin to
 * `openbot login --claim`, redact its output, then verify `openbot status`.
 */
export async function signInWithClaim(ctx, api, machine, claim, options = {}) {
    const ready = await waitUntilReadyForClaim(api, machine.id, options.wait);
    if (!ready) {
        const timeoutMs = options.wait?.timeoutMs ?? 90_000;
        const timeoutLabel = timeoutMs >= 1000
            ? `${Math.round(timeoutMs / 1000)} s`
            : `${timeoutMs} ms`;
        return {
            ok: false,
            reason: "not-ready",
            message: `OpenBot on ${machine.name} did not become ready for a claim within ${timeoutLabel}`,
        };
    }
    const obName = isValidServerName(machine.name) ? machine.name : undefined;
    const loginCommand = `sudo -u openbot -H openbot login --claim${obName !== undefined ? ` --name ${obName}` : ""}`;
    let loginResult;
    try {
        loginResult = await api.exec(machine.id, loginCommand, {
            stdin: `${claim}\n`,
        });
    }
    catch (error) {
        return {
            ok: false,
            reason: "exec-error",
            message: `could not sign ${machine.name} in with the claim: ${errorMessage(error)}`,
        };
    }
    const loginStdout = redact(loginResult.stdout, claim).replace(/\n+$/, "");
    if (loginStdout) {
        for (const line of loginStdout.split("\n")) {
            ctx.output.out(line);
        }
    }
    const loginStderr = redact(loginResult.stderr, claim).replace(/\n+$/, "");
    if (loginStderr) {
        for (const line of loginStderr.split("\n")) {
            ctx.output.err(line);
        }
    }
    if (loginResult.exitCode !== 0) {
        return {
            ok: false,
            reason: "login-failed",
            message: `OpenBot claim sign-in failed on ${machine.name} (exit code ${loginResult.exitCode})`,
        };
    }
    let statusResult;
    try {
        statusResult = await api.exec(machine.id, OPENBOT_STATUS_COMMAND);
    }
    catch (error) {
        return {
            ok: false,
            reason: "verify-failed",
            message: `could not verify OpenBot sign-in on ${machine.name}: ${errorMessage(error)}`,
        };
    }
    if (statusResult.exitCode !== 0) {
        return {
            ok: false,
            reason: "verify-failed",
            message: `'sudo openbot status' failed on ${machine.name} after the claim (try: boxd-openbot logs ${machine.name})`,
            status: statusResult,
        };
    }
    const verified = parseStatus(statusResult.stdout);
    if (!verified.signedIn) {
        return {
            ok: false,
            reason: "verify-failed",
            message: `OpenBot on ${machine.name} is not signed in after redeeming the claim`,
            status: statusResult,
        };
    }
    return { ok: true, status: statusResult, verified };
}
export async function run(ctx, args) {
    const { out, err } = ctx.output;
    const dry = (line) => out(`[dry-run] ${line}`);
    const step = (message) => out(`\n==> ${message}`);
    let claim;
    const fail = (message) => {
        err(`boxd-openbot: ${redact(message, claim)}`);
        return 1;
    };
    const usage = "usage: boxd-openbot signin NAME [--claim-file PATH | --claim-env VAR]";
    const usageError = (message) => {
        err(`boxd-openbot: ${message}`);
        err(usage);
        return 2;
    };
    const name = args.positionals[0];
    if (name === undefined || name === "") {
        return usageError("signin needs a machine name");
    }
    if (args.positionals.length > 1) {
        return usageError(`unexpected argument for signin: ${args.positionals[1] ?? ""}`);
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
    if (!hasClaim) {
        return fail("signin requires a claim: pass --claim-file PATH or --claim-env VAR");
    }
    try {
        claim = await readClaim(ctx, { file: claimFile, envVar: claimEnv });
    }
    catch (error) {
        return fail(errorMessage(error));
    }
    if (!claim) {
        return fail("no claim was read; refusing to continue with an empty claim");
    }
    const obName = isValidServerName(name) ? name : undefined;
    const loginCommand = `sudo -u openbot -H openbot login --claim${obName !== undefined ? ` --name ${obName}` : ""}`;
    if (ctx.dryRun) {
        dry(`boxd machine get ${name} --json`);
        dry(`boxd machine exec ${name} -- '${OPENBOT_STATUS_COMMAND}'    # refuse if already signed in; sudo openbot logout is not done automatically`);
        dry(`# wait until OpenBot is ready for a claim: poll ${OPENBOT_STATUS_COMMAND} every 2 s up to 90 s until Account: signed out and Server: unconfigured on 3 consecutive polls`);
        dry(`printf '%s\\n' '<redacted>' | boxd machine exec ${name} -- '${loginCommand}'`);
        dry(`boxd machine exec ${name} -- '${OPENBOT_STATUS_COMMAND}'    # verify signed in`);
        if (obName === undefined) {
            dry(`# --name omitted: '${name}' is not a 6-32 character OpenBot server name; OpenBot uses "OpenBot" (rename later with: sudo openbot name <name>)`);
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
    let machine;
    try {
        machine = await api.getMachine(name);
    }
    catch (error) {
        return fail(`could not get machine ${name}: ${errorMessage(error)}`);
    }
    step(`Checking OpenBot on ${name}`);
    let initialResult;
    try {
        initialResult = await api.exec(machine.id, OPENBOT_STATUS_COMMAND);
    }
    catch (error) {
        return fail(`could not check OpenBot status on ${name}: ${errorMessage(error)}`);
    }
    const initialStatus = parseStatus(initialResult.stdout);
    if (initialStatus.signedIn) {
        const account = initialStatus.account ? ` as ${initialStatus.account}` : "";
        err(`boxd-openbot: refusing to sign in ${name}: it is already signed in to OpenBot${account}.`);
        err(`  To switch accounts, \`sudo openbot logout\` would be needed on ${name}; it is NOT done automatically.`);
        return 1;
    }
    const result = await signInWithClaim(ctx, api, machine, claim);
    if (!result.ok) {
        err(`boxd-openbot: ${redact(result.message, claim)}`);
        if (result.reason === "not-ready") {
            err("  No claim was sent.");
            err(`  Check \`boxd-openbot status ${name}\`; once OpenBot is ready, get a NEW claim and run:`);
        }
        else {
            err("  Get a NEW claim and run:");
        }
        err(`    boxd-openbot signin ${name} --claim-file PATH`);
        err(`    boxd-openbot signin ${name} --claim-env VAR`);
        return 1;
    }
    const statusText = redact(result.status.stdout, claim).replace(/\n+$/, "");
    if (statusText) {
        for (const line of statusText.split("\n")) {
            out(line);
        }
    }
    out("");
    out(`OpenBot on ${name} is signed in with the claim.`);
    if (obName !== undefined) {
        out(`It should appear in the OpenBot desktop app's server list as '${obName}'.`);
    }
    else {
        out("It should appear in the OpenBot desktop app's server list as 'OpenBot'.");
        out(`Server name: '${name}' is not a 6-32 character OpenBot server name, so --name was omitted; rename later with: sudo openbot name <name>`);
    }
    out(`Check on the VM:  ssh ${name}.boxd   (then: sudo openbot status)`);
    out("");
    out("Useful commands:");
    out(`  boxd-openbot status ${name}`);
    out(`  boxd-openbot logs ${name}`);
    out(`  boxd-openbot destroy ${name}`);
    return 0;
}
//# sourceMappingURL=signin.js.map