import { flagBool } from "../args.js";
import { errorMessage, isValidMachineName } from "../openbot.js";
import { CLI_VERSION } from "../version.js";
import { CLONE_SECRET_NAME, createKeySecretFix, DROPIN_PATH, EGRESS_CA_PATH, enableCloneFix, } from "./enable-clone.js";
const SKILL_FILES = [
    ".claude/skills/openbot-clone/SKILL.md",
    ".codex/skills/openbot-clone/SKILL.md",
    ".agents/skills/openbot-clone/SKILL.md",
];
async function fileExists(ctx, path) {
    try {
        await ctx.readFile(path);
        return true;
    }
    catch {
        return false;
    }
}
async function readOptionalFile(ctx, path) {
    try {
        const content = (await ctx.readFile(path)).trim();
        return content === "" ? undefined : content;
    }
    catch {
        return undefined;
    }
}
function outputExcerpt(result) {
    const text = `${result.stdout}${result.stderr}`.trim();
    if (!text) {
        return `exit code ${result.exitCode}`;
    }
    const firstLine = text.split("\n")[0] ?? text;
    return firstLine.length > 200 ? `${firstLine.slice(0, 200)}…` : firstLine;
}
function renderChecks(ctx, checks, asJson) {
    if (asJson) {
        ctx.output.out(JSON.stringify({ checks }));
    }
    else {
        for (const check of checks) {
            ctx.output.out(`${check.ok ? "✓" : "✗"} ${check.name} — ${check.detail}`);
            if (!check.ok && check.fix) {
                ctx.output.out(`  fix: ${check.fix}`);
            }
        }
    }
    return checks.every((check) => check.ok) ? 0 : 1;
}
function secretExists(secrets) {
    return secrets.some((secret) => secret.name === CLONE_SECRET_NAME);
}
async function runLocalChecks(ctx, selfName) {
    const checks = [];
    const home = ctx.env.HOME ?? "/var/lib/openbot";
    checks.push({
        name: "cli-version",
        ok: true,
        detail: `boxd-openbot ${CLI_VERSION}`,
        fix: "",
    });
    const missingSkills = [];
    for (const rel of SKILL_FILES) {
        if (!(await fileExists(ctx, `${home}/${rel}`))) {
            missingSkills.push(rel);
        }
    }
    checks.push({
        name: "skill-files",
        ok: missingSkills.length === 0,
        detail: missingSkills.length === 0
            ? "installed in ~/.claude/skills, ~/.codex/skills and ~/.agents/skills"
            : `missing ${missingSkills.map((rel) => `~/${rel}`).join(", ")}`,
        fix: missingSkills.length === 0 ? "" : enableCloneFix(selfName),
    });
    const hasBoxdKey = Boolean(ctx.env[CLONE_SECRET_NAME]);
    checks.push({
        name: CLONE_SECRET_NAME,
        ok: hasBoxdKey,
        detail: hasBoxdKey
            ? `${CLONE_SECRET_NAME} is set in the environment`
            : `${CLONE_SECRET_NAME} is not set in the environment`,
        fix: hasBoxdKey ? "" : createKeySecretFix(selfName),
    });
    const caPath = ctx.env.NODE_EXTRA_CA_CERTS?.trim() ?? "";
    let caDetail = "NODE_EXTRA_CA_CERTS is not set";
    let caOk = false;
    if (caPath) {
        caOk = await fileExists(ctx, caPath);
        caDetail = caOk
            ? `NODE_EXTRA_CA_CERTS=${caPath} (file exists)`
            : `NODE_EXTRA_CA_CERTS=${caPath} but the file does not exist`;
    }
    checks.push({
        name: "NODE_EXTRA_CA_CERTS",
        ok: caOk,
        detail: caDetail,
        fix: caOk
            ? ""
            : `${enableCloneFix(selfName)} (writes the OpenBot service drop-in and restarts OpenBot)`,
    });
    let api;
    let apiError;
    try {
        api = await ctx.boxd();
    }
    catch (error) {
        apiError = errorMessage(error);
    }
    let selfMachine;
    if (api === undefined) {
        checks.push({
            name: "boxd-reachable",
            ok: false,
            detail: `boxd client unavailable: ${apiError ?? "unknown error"}`,
            fix: createKeySecretFix(selfName),
        });
    }
    else {
        try {
            selfMachine = await api.getMachine(selfName);
            checks.push({
                name: "boxd-reachable",
                ok: true,
                detail: `connected to ${selfMachine.name} (${selfMachine.id})`,
                fix: "",
            });
        }
        catch (error) {
            checks.push({
                name: "boxd-reachable",
                ok: false,
                detail: `getMachine(${selfName}) failed: ${errorMessage(error)}`,
                fix: createKeySecretFix(selfName),
            });
        }
    }
    if (api === undefined || selfMachine === undefined) {
        checks.push({
            name: "egress-change",
            ok: false,
            detail: "skipped: boxd machine is not reachable",
            fix: createKeySecretFix(selfName),
        });
    }
    else {
        try {
            const current = await api.getEgressAllow(selfMachine.id);
            await api.setEgressAllow(selfMachine.id, current);
            checks.push({
                name: "egress-change",
                ok: true,
                detail: `no-op setEgressAllow(${selfMachine.name}, current allowlist) succeeded`,
                fix: "",
            });
        }
        catch (error) {
            checks.push({
                name: "egress-change",
                ok: false,
                detail: `setEgressAllow(${selfMachine.name}, current) failed: ${errorMessage(error)}`,
                fix: createKeySecretFix(selfName),
            });
        }
    }
    if (api === undefined) {
        checks.push({
            name: "machine-slot",
            ok: false,
            detail: `could not count machines: ${apiError ?? "boxd client unavailable"}`,
            fix: createKeySecretFix(selfName),
        });
    }
    else {
        let machineCount;
        let listError;
        try {
            machineCount = (await api.listMachines({})).length;
        }
        catch (error) {
            listError = errorMessage(error);
        }
        if (machineCount === undefined) {
            checks.push({
                name: "machine-slot",
                ok: false,
                detail: `listMachines failed: ${listError ?? "unknown error"}`,
                fix: enableCloneFix(selfName),
            });
        }
        else {
            let limit;
            try {
                limit = await api.getMachineLimit();
            }
            catch {
                limit = undefined;
            }
            if (limit !== undefined &&
                typeof limit.maxVms === "number" &&
                limit.maxVms > 0) {
                const used = Math.max(machineCount, typeof limit.vmCount === "number" ? limit.vmCount : 0);
                // boxd caps an org without a payment method at 2 machines, and the
                // machine-limit API doesn't report that cap (max_vms stays at the
                // plan's number). Count 2 as full: a false alarm on a paid account
                // costs a re-check, a wasted claim costs the user an approval.
                const unpaidCap = 2;
                const ok = used < limit.maxVms && used < unpaidCap;
                checks.push({
                    name: "machine-slot",
                    ok,
                    detail: ok
                        ? `${used} machine(s) in use; the clone needs one more (an account without a payment method can have ${unpaidCap})`
                        : used >= limit.maxVms
                            ? `${used} of ${limit.maxVms} machine slots used; no free slot for the clone`
                            : `${used} machines in use; an account without a payment method can have ${unpaidCap}, so the clone may not fit`,
                    fix: ok
                        ? ""
                        : "destroy an unused machine, or add a payment method in the boxd console (raises the limit); if the account already has one, ignore this",
                });
            }
            else {
                checks.push({
                    name: "machine-slot",
                    ok: true,
                    detail: `${machineCount} machine(s) in the account; machine limit unknown — you may hit the org limit`,
                    fix: "",
                });
            }
        }
    }
    return checks;
}
async function runRemoteChecks(api, machine) {
    const name = machine.name;
    const checks = [];
    let cliResult;
    let cliError;
    try {
        cliResult = await api.exec(machine.id, `sudo -u openbot -H bash -lc '~/.local/bin/boxd-openbot --version'`);
    }
    catch (error) {
        cliError = errorMessage(error);
    }
    if (cliResult === undefined) {
        checks.push({
            name: "cli-version",
            ok: false,
            detail: `could not check ~/.local/bin/boxd-openbot on ${name}: ${cliError ?? "unknown error"}`,
            fix: enableCloneFix(name),
        });
    }
    else {
        const cliText = cliResult.stdout.trim();
        const cliOk = cliResult.exitCode === 0 &&
            (/^boxd-openbot\s+\S+/.test(cliText) || /^\d+\.\d+\.\d+/.test(cliText));
        checks.push({
            name: "cli-version",
            ok: cliOk,
            detail: cliOk
                ? (cliText.split("\n")[0] ?? cliText)
                : `~/.local/bin/boxd-openbot --version failed: ${outputExcerpt(cliResult)}`,
            fix: cliOk ? "" : enableCloneFix(name),
        });
    }
    let skillsResult;
    let skillsError;
    try {
        skillsResult = await api.exec(machine.id, `sudo -u openbot -H bash -lc 'for f in ${SKILL_FILES.join(" ")}; do [ -f "$HOME/$f" ] || { echo "missing $f"; exit 1; }; done'`);
    }
    catch (error) {
        skillsError = errorMessage(error);
    }
    if (skillsResult === undefined) {
        checks.push({
            name: "skill-files",
            ok: false,
            detail: `could not check skill files on ${name}: ${skillsError ?? "unknown error"}`,
            fix: enableCloneFix(name),
        });
    }
    else {
        const skillsOk = skillsResult.exitCode === 0;
        checks.push({
            name: "skill-files",
            ok: skillsOk,
            detail: skillsOk
                ? "installed in ~/.claude/skills, ~/.codex/skills and ~/.agents/skills"
                : `check failed: ${outputExcerpt(skillsResult)}`,
            fix: skillsOk ? "" : enableCloneFix(name),
        });
    }
    let dropinResult;
    let dropinError;
    try {
        dropinResult = await api.exec(machine.id, `sudo cat ${DROPIN_PATH} 2>/dev/null || true`);
    }
    catch (error) {
        dropinError = errorMessage(error);
    }
    if (dropinResult === undefined) {
        checks.push({
            name: "service-environment",
            ok: false,
            detail: `could not read ${DROPIN_PATH} on ${name}: ${dropinError ?? "unknown error"}`,
            fix: enableCloneFix(name),
        });
    }
    else {
        const dropinText = dropinResult.stdout;
        const hasKey = dropinText.includes(`Environment=${CLONE_SECRET_NAME}=`);
        const hasCa = dropinText.includes(`Environment=NODE_EXTRA_CA_CERTS=${EGRESS_CA_PATH}`);
        const dropinOk = dropinResult.exitCode === 0 && hasKey && hasCa;
        checks.push({
            name: "service-environment",
            ok: dropinOk,
            detail: dropinOk
                ? `${DROPIN_PATH} sets ${CLONE_SECRET_NAME} and NODE_EXTRA_CA_CERTS`
                : `${DROPIN_PATH} is missing ${[
                    ...(!hasKey ? [CLONE_SECRET_NAME] : []),
                    ...(!hasCa ? ["NODE_EXTRA_CA_CERTS"] : []),
                ].join(" and ") || "expected Environment lines"}`,
            fix: dropinOk ? "" : enableCloneFix(name),
        });
    }
    let secretCheckOk = false;
    let secretDetail = "";
    try {
        const secrets = await api.listSecrets();
        secretCheckOk = secretExists(secrets);
        secretDetail = secretCheckOk
            ? `secret ${CLONE_SECRET_NAME} exists in the boxd account`
            : `secret ${CLONE_SECRET_NAME} is not set in the boxd account`;
    }
    catch (error) {
        secretDetail = `could not list boxd secrets: ${errorMessage(error)}`;
    }
    checks.push({
        name: "account-secret",
        ok: secretCheckOk,
        detail: secretDetail,
        fix: secretCheckOk ? "" : createKeySecretFix(name),
    });
    return checks;
}
export async function run(ctx, args) {
    const { err } = ctx.output;
    const usage = "usage: boxd-openbot doctor [NAME] [--json]";
    const usageError = (message) => {
        err(`boxd-openbot: ${message}`);
        err(usage);
        return 2;
    };
    const fail = (message) => {
        err(`boxd-openbot: ${message}`);
        return 1;
    };
    if (args.positionals.length > 1) {
        return usageError(`unexpected argument for doctor: ${args.positionals[1] ?? ""}`);
    }
    const asJson = ctx.json || flagBool(args, "json");
    const argName = args.positionals[0];
    if (argName !== undefined && argName !== "") {
        if (!isValidMachineName(argName)) {
            return fail(`invalid machine name '${argName}' (use letters, digits, '.', '_' or '-', not starting with '-')`);
        }
    }
    if (argName !== undefined && argName !== "") {
        let api;
        try {
            api = await ctx.boxd();
        }
        catch (error) {
            return fail(errorMessage(error));
        }
        let machine;
        try {
            machine = await api.getMachine(argName);
        }
        catch (error) {
            return fail(`could not get machine ${argName}: ${errorMessage(error)}`);
        }
        const checks = await runRemoteChecks(api, machine);
        return renderChecks(ctx, checks, asJson);
    }
    const selfName = await readOptionalFile(ctx, "/etc/boxd/vm_name");
    if (selfName === undefined) {
        return fail("doctor without NAME only works inside a boxd machine (no /etc/boxd/vm_name); run `boxd-openbot doctor NAME` from outside");
    }
    const checks = await runLocalChecks(ctx, selfName);
    return renderChecks(ctx, checks, asJson);
}
//# sourceMappingURL=doctor.js.map