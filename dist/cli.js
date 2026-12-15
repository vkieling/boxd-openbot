#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { parseArgs } from "./args.js";
import { createBoxdApi } from "./boxd.js";
import { run as runBake } from "./commands/bake.js";
import { run as runCreate } from "./commands/create.js";
import { run as runDestroy } from "./commands/destroy.js";
import { run as runDoctor } from "./commands/doctor.js";
import { run as runEnableClone } from "./commands/enable-clone.js";
import { run as runFork } from "./commands/fork.js";
import { run as runList } from "./commands/list.js";
import { run as runLogs } from "./commands/logs.js";
import { run as runSignin } from "./commands/signin.js";
import { run as runStatus } from "./commands/status.js";
import { errorMessage } from "./openbot.js";
import { CLI_VERSION } from "./version.js";
const AUTH_MESSAGE = "not authenticated: set BOXD_API_KEY or BOXD_TOKEN. Create a key with: boxd auth keys create boxd-openbot (or https://app.boxd.sh/keys), then export BOXD_API_KEY";
const RUNNERS = {
    create: runCreate,
    fork: runFork,
    signin: runSignin,
    "enable-clone": runEnableClone,
    doctor: runDoctor,
    bake: runBake,
    status: runStatus,
    list: runList,
    logs: runLogs,
    destroy: runDestroy,
};
const output = {
    out(line) {
        process.stdout.write(`${line}\n`);
    },
    err(line) {
        process.stderr.write(`${line}\n`);
    },
};
function confirmWithReadline(question) {
    return new Promise((resolve) => {
        const rl = createInterface({
            input: process.stdin,
            output: process.stdout,
        });
        let settled = false;
        const finish = (value) => {
            if (settled) {
                return;
            }
            settled = true;
            rl.close();
            resolve(value);
        };
        rl.question(question, (answer) => {
            finish(/^(y|yes)$/i.test(answer.trim()));
        });
        rl.on("close", () => {
            finish(false);
        });
    });
}
function oneLine(message) {
    return message.replace(/\s*\r?\n\s*/g, " ").trim();
}
export async function main(argv = process.argv.slice(2)) {
    const parsed = parseArgs(argv);
    if (parsed.kind === "help") {
        process.stdout.write(`${parsed.text}\n`);
        return 0;
    }
    if (parsed.kind === "version") {
        process.stdout.write(`boxd-openbot ${CLI_VERSION}\n`);
        return 0;
    }
    if (parsed.kind === "error") {
        process.stderr.write(`boxd-openbot: ${parsed.message}\n`);
        process.stderr.write(`${parsed.usage}\n`);
        return parsed.exitCode;
    }
    const args = parsed.args;
    let apiPromise;
    let openedApi;
    const ctx = {
        async boxd() {
            if (apiPromise === undefined) {
                // No key check here: inside a boxd machine the SDK signs in with
                // the machine's own credential, without BOXD_API_KEY.
                apiPromise = Promise.resolve().then(async () => {
                    const api = await createBoxdApi();
                    openedApi = api;
                    return api;
                });
            }
            return apiPromise;
        },
        output,
        dryRun: args.flags["dry-run"] === true,
        json: args.flags.json === true,
        env: process.env,
        readFile(path) {
            return readFile(path, "utf8");
        },
        interactive: Boolean(process.stdin.isTTY),
        confirm: confirmWithReadline,
    };
    const runner = RUNNERS[parsed.command.name];
    if (runner === undefined) {
        process.stderr.write(`boxd-openbot: unknown command: ${parsed.command.name}\n`);
        return 2;
    }
    try {
        return await runner(ctx, args);
    }
    catch (error) {
        const message = oneLine(errorMessage(error));
        process.stderr.write(`boxd-openbot: ${message}\n`);
        if (/missing.?credentials|authenticat/i.test(message)) {
            process.stderr.write(`boxd-openbot: ${AUTH_MESSAGE}\n`);
        }
        return 1;
    }
    finally {
        if (openedApi !== undefined) {
            try {
                await openedApi.close();
            }
            catch {
                // Closing errors should not mask the command result.
            }
        }
    }
}
// Inside a boxd machine, HTTPS from the machine goes through boxd's egress
// proxy (which also swaps a host-bound secret's placeholder for its value),
// so Node must trust boxd's egress CA. boxd sets NODE_EXTRA_CA_CERTS for its
// own users, but agent CLIs (Claude Code, Codex) drop NODE_* variables from
// the commands they run. Node reads that variable only at startup, so run
// this CLI once more with it set.
const BOXD_EGRESS_CA = "/usr/local/share/ca-certificates/boxd-egress.crt";
if (!process.env.NODE_EXTRA_CA_CERTS &&
    !process.env.BOXD_OPENBOT_REEXEC &&
    existsSync(BOXD_EGRESS_CA)) {
    const child = spawnSync(process.execPath, process.argv.slice(1), {
        stdio: "inherit",
        env: {
            ...process.env,
            NODE_EXTRA_CA_CERTS: BOXD_EGRESS_CA,
            BOXD_OPENBOT_REEXEC: "1",
        },
    });
    process.exitCode = child.status ?? 1;
}
else {
    main().then((code) => {
        process.exitCode = code;
    });
}
//# sourceMappingURL=cli.js.map