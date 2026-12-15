import { hostname } from "node:os";
import { flagBool, flagString } from "../args.js";
import { displayUrl, errorMessage, isValidMachineName, isValidServerName, OPENBOT_STATUS_COMMAND, parseDuration, parseStatus, RESTART_OPENBOT_COMMAND, readClaim, redact, } from "../openbot.js";
import { LABELS, } from "../types.js";
import { signInWithClaim } from "./signin.js";
/** Injectable environment hooks for tests. */
export const deps = {
    hostname: () => hostname(),
};
/** Allowlist that blocks OpenBot but keeps boxd reachable. */
export const BOXD_ONLY = ["boxd.sh", "*.boxd.sh"];
/** BOXD_ONLY plus the host of BOXD_BASE_URL / BOXD_API_URL when set. */
export function boxdOnlyEgress(env) {
    const entries = [...BOXD_ONLY];
    for (const key of ["BOXD_BASE_URL", "BOXD_API_URL"]) {
        const raw = env[key];
        if (!raw) {
            continue;
        }
        let host = "";
        try {
            host = new URL(raw).hostname;
        }
        catch {
            const first = raw.replace(/^[a-z]+:\/\//i, "").split(/[/:?#]/, 1)[0];
            host = first ? first.toLowerCase() : "";
        }
        if (host && !entries.includes(host)) {
            entries.push(host);
        }
    }
    return entries;
}
/** One root exec script that moves the copied OpenBot identity files aside. */
export function reidentifyCleanupScript(src) {
    const lines = [
        // The copy can't reach OpenBot (boxd-only egress), so this logout only
        // clears local state; it can't revoke the source's session. It also
        // needs the running server, which the live fork copied.
        'set -eu; systemctl start openbot; i=0; while [ "$i" -lt 60 ] && ! openbot status >/dev/null 2>&1; do i=$((i + 1)); sleep 1; done; timeout 60 openbot logout >/dev/null 2>&1 || true',
        "systemctl stop openbot",
        "D=/var/lib/openbot/.config/OpenBot",
        `B=/var/lib/openbot/identity-from-${src}`,
        "install -d -o openbot -g openbot -m 700 $B",
        'if [ -e "$D/openbot-team-server-v2.json" ]; then mv -f "$D/openbot-team-server-v2.json" "$B/openbot-team-server-v2.json"; fi',
        'if [ -e "$D/openbot-central-auth-v1.bin" ]; then mv -f "$D/openbot-central-auth-v1.bin" "$B/openbot-central-auth-v1.bin"; fi',
        'if [ -e "$D/openbot-analytics-install-id-v1.json" ]; then mv -f "$D/openbot-analytics-install-id-v1.json" "$B/openbot-analytics-install-id-v1.json"; fi',
        "rm -f /etc/machine-id /var/lib/dbus/machine-id; systemd-machine-id-setup; ln -sf /etc/machine-id /var/lib/dbus/machine-id; systemctl restart systemd-journald",
        'systemctl start openbot; ok=0; i=0; while [ "$i" -lt 60 ]; do if status=$(openbot status 2>/dev/null); then ok=1; break; fi; i=$((i + 1)); sleep 1; done; [ "$ok" -eq 1 ] || { echo "openbot status did not answer within 60 seconds" >&2; exit 1; }; printf \'%s\\n\' "$status"; if printf \'%s\\n\' "$status" | grep -q \'^Account: [^ ]*@\'; then echo "openbot is still signed in after removing the copied identity" >&2; exit 1; fi; exit 0',
    ];
    return `sudo bash -s <<'OPENBOT_REIDENTIFY'\n${lines.join("\n")}\nOPENBOT_REIDENTIFY`;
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
    const usage = "usage: boxd-openbot fork SRC NEW [--delete-after DUR] [--claim-file PATH | --claim-env VAR] [--reidentify] [--force]";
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
    const reidentify = flagBool(args, "reidentify");
    const force = flagBool(args, "force");
    if (reidentify && !hasClaim) {
        return fail("--reidentify requires a claim: pass --claim-file PATH or --claim-env VAR");
    }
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
    const printStatusBlock = (label, result) => {
        out("");
        out(label);
        const text = redact(result.stdout, claim).replace(/\n+$/, "");
        if (text) {
            for (const line of text.split("\n")) {
                out(line);
            }
        }
    };
    if (ctx.dryRun) {
        const labelArgs = `--label app=${LABELS.app} --label created-by=${LABELS["created-by"]}`;
        const deleteArg = deleteAfterRaw !== undefined ? ` --delete-after '${deleteAfterRaw}'` : "";
        if (reidentify) {
            const boxdOnly = boxdOnlyEgress(ctx.env);
            dry(`boxd machine get ${src} --json`);
            dry(`boxd machine egress get ${src}    # prev = getEgressAllow(${src})`);
            dry(`boxd machine egress set ${src} ${JSON.stringify(boxdOnly)}    # BOXD_ONLY blocks OpenBot; prev is restored in finally`);
            dry(`boxd machine fork ${src} ${newName} ${labelArgs}${deleteArg} --json`);
            dry(`# self-fork guard: if os.hostname() === ${newName}, exit 0 silently (duplicate CLI inside the fork)`);
            dry(`boxd machine egress set ${src} prev    # restore ${src}'s previous allowlist in finally`);
            const scriptLines = reidentifyCleanupScript(src).split("\n");
            dry(`boxd machine exec ${newName} -- '${scriptLines[0] ?? ""}'    # offline cleanup of the copied OpenBot identity`);
            for (const line of scriptLines.slice(1)) {
                dry(`  ${line}`);
            }
            dry(`boxd machine egress set ${newName} prev    # restore the source's original allowlist on the copy`);
            dry(`boxd machine exec ${newName} -- '${RESTART_OPENBOT_COMMAND}'    # restart OpenBot fresh with internet`);
            dry(`# wait until OpenBot is ready for a claim: poll ${OPENBOT_STATUS_COMMAND} every 2 s up to 90 s until Account: signed out and Server: unconfigured on 3 consecutive polls`);
            dry(`printf '%s\\n' '<redacted>' | boxd machine exec ${newName} -- '${claimLoginCommand}'`);
            dry(`boxd machine exec ${newName} -- '${OPENBOT_STATUS_COMMAND}'    # verify the copy is signed in`);
            dry(`boxd machine exec ${src} -- '${OPENBOT_STATUS_COMMAND}'    # verify the source is still signed in/online`);
            if (obName === undefined) {
                out(`# --name omitted for claim login: '${newName}' is not a 6-32 character OpenBot server name; OpenBot uses "OpenBot" (rename later with: sudo openbot name <name>)`);
            }
            return 0;
        }
        dry(`boxd machine exec ${src} -- '${OPENBOT_STATUS_COMMAND}'    # refuse if signed in unless --force`);
        dry(`boxd machine get ${src} --json`);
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
    if (reidentify) {
        const reidentifyClaim = claim;
        if (reidentifyClaim === undefined) {
            return fail("--reidentify requires a claim: pass --claim-file PATH or --claim-env VAR");
        }
        const boxdOnly = boxdOnlyEgress(ctx.env);
        const identityBackup = `/var/lib/openbot/identity-from-${src}`;
        const failAfterFork = (machine, message) => {
            err(`boxd-openbot: ${redact(message, claim)}`);
            err(`  The copy ${newName} (${machine.id}) still exists. Its OpenBot is stopped or offline; its copied identity files are backed up at ${identityBackup}.`);
            err(`  Destroy the copy with: boxd-openbot destroy ${newName}`);
            err(`  The source ${src} was left untouched beyond restoring its egress allowlist.`);
            return 1;
        };
        const failSignInMissing = (machine, message) => {
            err(`boxd-openbot: ${redact(message, claim)}`);
            err(`  The copy ${newName} (${machine.id}) exists with its old identity removed; only the sign-in is missing.`);
            err("  Do not fork again. Get a NEW claim and run:");
            err(`    boxd-openbot signin ${newName} --claim-file PATH`);
            err(`    boxd-openbot signin ${newName} --claim-env VAR`);
            err(`  Its copied identity files are backed up at ${identityBackup}.`);
            return 1;
        };
        let prev = [];
        let hasPrev = false;
        let forked;
        let selfForked = false;
        let stage = "getEgress";
        let failure;
        let failed = false;
        try {
            prev = await api.getEgressAllow(source.id);
            hasPrev = true;
            stage = "setEgress";
            await api.setEgressAllow(source.id, boxdOnly);
            stage = "fork";
            forked = await api.forkMachine(source.id, {
                name: newName,
                labels: { ...LABELS },
                ...(deleteAfterSeconds !== undefined ? { deleteAfterSeconds } : {}),
            });
            // If this CLI runs inside the source VM, the fork also copied this
            // process and our hostname is now the new machine's name: we are the
            // duplicate in the copy, so exit silently without touching anything.
            if (deps.hostname() === newName) {
                selfForked = true;
                return 0;
            }
        }
        catch (error) {
            failed = true;
            failure = error;
        }
        finally {
            if (!selfForked && hasPrev) {
                try {
                    await api.setEgressAllow(source.id, prev);
                }
                catch (restoreError) {
                    if (!failed) {
                        failed = true;
                        failure = restoreError;
                        stage = "restore";
                    }
                }
            }
        }
        if (failed) {
            if (stage === "getEgress") {
                return fail(`could not read egress allowlist for ${src}: ${errorMessage(failure)}`);
            }
            if (stage === "setEgress") {
                return fail(`could not set blocking egress allowlist on ${src}: ${errorMessage(failure)}`);
            }
            if (stage === "restore") {
                if (forked !== undefined) {
                    return failAfterFork(forked, `could not restore egress allowlist on ${src}: ${errorMessage(failure)}`);
                }
                return fail(`could not restore egress allowlist on ${src}: ${errorMessage(failure)}`);
            }
            return fail(`could not fork ${src} to ${newName}: ${errorMessage(failure)}`);
        }
        if (forked === undefined) {
            return fail(`fork of ${src} did not return a machine`);
        }
        const copy = forked;
        const forkedUrl = copy.url ? ` at ${displayUrl(copy.url)}` : "";
        out("");
        out(`Machine ${newName} was forked from ${src}${forkedUrl}.`);
        step(`Resetting the copied OpenBot identity on ${newName} (offline)`);
        let cleanupResult;
        try {
            cleanupResult = await api.exec(copy.id, reidentifyCleanupScript(src));
        }
        catch (error) {
            return failAfterFork(copy, `could not reset the copied OpenBot identity on ${newName}: ${errorMessage(error)}`);
        }
        if (cleanupResult.exitCode !== 0) {
            const detail = redact(`${cleanupResult.stdout}${cleanupResult.stderr}`, claim).trim();
            if (detail) {
                for (const line of detail.split("\n")) {
                    err(line);
                }
            }
            return failAfterFork(copy, `resetting the copied OpenBot identity failed on ${newName} (exit code ${cleanupResult.exitCode})`);
        }
        step(`Restoring egress on ${newName} to the source's original allowlist`);
        try {
            await api.setEgressAllow(copy.id, prev);
        }
        catch (error) {
            return failAfterFork(copy, `could not restore egress allowlist on ${newName}: ${errorMessage(error)}`);
        }
        step(`Restarting OpenBot on ${newName} with internet`);
        let restartResult;
        try {
            restartResult = await api.exec(copy.id, RESTART_OPENBOT_COMMAND);
        }
        catch (error) {
            return failAfterFork(copy, `could not restart OpenBot on ${newName}: ${errorMessage(error)}`);
        }
        if (restartResult.exitCode !== 0) {
            return failAfterFork(copy, `restarting OpenBot on ${newName} failed (exit code ${restartResult.exitCode})`);
        }
        step(`Waiting for OpenBot on ${newName} to be ready for a claim`);
        const signInResult = await signInWithClaim(ctx, api, copy, reidentifyClaim);
        if (!signInResult.ok) {
            return failSignInMissing(copy, signInResult.message ?? `could not sign ${newName} in with the claim`);
        }
        const copyStatusResult = signInResult.status;
        step(`Verifying OpenBot on ${newName} and ${src}`);
        let sourceStatusResult;
        try {
            sourceStatusResult = await api.exec(source.id, OPENBOT_STATUS_COMMAND);
        }
        catch (error) {
            return failAfterFork(copy, `could not verify the source ${src} is still signed in: ${errorMessage(error)}`);
        }
        if (sourceStatusResult.exitCode !== 0) {
            return failAfterFork(copy, `'sudo openbot status' failed on source ${src} after the fork`);
        }
        const sourceStatus = parseStatus(sourceStatusResult.stdout);
        if (!sourceStatus.signedIn) {
            return failAfterFork(copy, `source ${src} is not signed in to OpenBot after the reidentify fork`);
        }
        if (sourceStatus.server !== undefined &&
            !/online/i.test(sourceStatus.server)) {
            return failAfterFork(copy, `source ${src} is not online after the reidentify fork (Server: ${sourceStatus.server})`);
        }
        printStatusBlock(`Copy ${newName} - sudo openbot status:`, copyStatusResult);
        printStatusBlock(`Source ${src} - sudo openbot status:`, sourceStatusResult);
        out("");
        out(`OpenBot on ${newName} is signed in with the claim. The agents, chats and files were copied to the new server.`);
        if (obName !== undefined) {
            out(`The new server appears in the OpenBot app as '${obName}'.`);
        }
        else {
            out("The new server appears in the OpenBot app as 'OpenBot'.");
            printClaimRename();
        }
        out(`The source ${src} is still signed in and online.`);
        printUsefulCommands();
        return 0;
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