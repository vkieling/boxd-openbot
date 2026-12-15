// Real BoxdApi implementation on top of @boxd-sh/sdk.
import { readFileSync } from "node:fs";
import { Boxd, NotFoundError, } from "@boxd-sh/sdk";
import { SIZES, } from "./types.js";
/**
 * The SDK signs in automatically inside a boxd machine, but only when it sees
 * BOXD_VM_ID / BOXD_VM_NAME / BOXD_PROXY_ENDPOINT in the environment. Services
 * and `sudo -u` shells (like OpenBot's user `openbot`) don't inherit them, so
 * fill them in from /etc/boxd, which every boxd machine has.
 */
export function ensureInMachineHints(env = process.env, read = readTrimmed) {
    if (env.BOXD_API_KEY || env.BOXD_TOKEN)
        return;
    if (env.BOXD_VM_ID || env.BOXD_VM_NAME || env.BOXD_PROXY_ENDPOINT)
        return;
    const id = read("/etc/boxd/vm_id");
    const name = read("/etc/boxd/vm_name");
    if (id)
        env.BOXD_VM_ID = id;
    if (name)
        env.BOXD_VM_NAME = name;
}
function readTrimmed(path) {
    try {
        return readFileSync(path, "utf8").trim() || undefined;
    }
    catch {
        return undefined;
    }
}
/** Thrown when a machine id or name does not resolve. Recognised by isNotFound. */
export class MachineNotFoundError extends Error {
    machine;
    constructor(machine, cause) {
        super(`machine not found: ${machine}`, cause === undefined ? undefined : { cause });
        this.name = "MachineNotFoundError";
        this.machine = machine;
    }
}
/** Build the not-found error callers see for machines (used by the fake too). */
export function notFound(machine, cause) {
    return new MachineNotFoundError(machine, cause);
}
export function isNotFound(err) {
    return err instanceof NotFoundError || err instanceof MachineNotFoundError;
}
function fail(operation, err) {
    const detail = err instanceof Error ? err.message : String(err);
    return new Error(`${operation}: ${detail}`, { cause: err });
}
function toSdkTiming(p) {
    if (p.deleteAfterSeconds !== undefined && p.deleteAfterCron !== undefined) {
        throw new Error("deleteAfterSeconds and deleteAfterCron are mutually exclusive");
    }
    return {
        ...(p.deleteAfterSeconds !== undefined
            ? { deleteAfter: p.deleteAfterSeconds }
            : {}),
        ...(p.deleteAfterCron !== undefined
            ? { deleteAfterCron: p.deleteAfterCron }
            : {}),
    };
}
/** Pure mapping from our create parameters to the SDK's machines.create params. */
export function createParams(p) {
    const timing = toSdkTiming(p);
    if (p.fromSnapshot !== undefined) {
        const params = {
            name: p.name,
            labels: p.labels,
            fromSnapshot: p.fromSnapshot,
            ...timing,
        };
        return params;
    }
    const params = {
        name: p.name,
        labels: p.labels,
        ...timing,
    };
    if (p.size !== undefined) {
        const size = SIZES[p.size];
        params.config = { vcpu: size.vcpu, memory: size.memory };
    }
    return params;
}
/** Map the SDK Machine model onto our shared MachineInfo contract. */
export function toMachineInfo(m) {
    const accessUrl = m.access?.url;
    return {
        id: m.id,
        name: m.name,
        status: m.status,
        region: m.region ?? null,
        vcpu: m.resources?.vcpu ?? null,
        memoryBytes: m.resources?.memoryBytes ?? null,
        labels: m.labels ?? {},
        url: accessUrl || `https://${m.name}.boxd.sh`,
        sshAlias: `${m.name}.boxd`,
        deleteAt: m.deleteAt ?? null,
        source: m.source ? `${m.source.kind}/${m.source.name}` : "standalone",
    };
}
async function execWithStdin(client, id, command, stdin, timeoutMs) {
    const stream = client.machines.streamExec(id, {
        command: ["bash", "-lc", command],
    });
    const collect = async (queue) => {
        const decoder = new TextDecoder();
        let text = "";
        for await (const chunk of queue) {
            text += decoder.decode(chunk, { stream: true });
        }
        return text + decoder.decode();
    };
    const done = (async () => {
        stream.write(stdin);
        stream.end();
        const [stdout, stderr, exitCode] = await Promise.all([
            collect(stream.stdout),
            collect(stream.stderr),
            stream.wait(),
        ]);
        return { stdout, stderr, exitCode };
    })();
    if (timeoutMs === undefined)
        return done;
    return await new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled)
                return;
            settled = true;
            stream.close();
            reject(new Error(`timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        timer.unref();
        done.then((result) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        }, (err) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            reject(err);
        });
    });
}
export function createBoxdApi(opts = {}) {
    // BOXD_* names are reserved for boxd's own env vars, so a key stored with
    // `boxd env set --secret` (e.g. bound to boxd.sh) needs another name.
    const fallbackKey = process.env.BOXD_API_KEY
        ? undefined
        : process.env.OPENBOT_BOXD_API_KEY;
    if (fallbackKey && !opts.apiKey && !opts.token && !process.env.BOXD_TOKEN) {
        opts = { ...opts, apiKey: fallbackKey };
    }
    ensureInMachineHints();
    const client = new Boxd(opts);
    return {
        async createMachine(params) {
            try {
                const machine = await client.machines.create(createParams(params));
                return toMachineInfo(machine);
            }
            catch (err) {
                throw fail("create machine", err);
            }
        },
        async waitUntilReady(id, timeoutMs) {
            try {
                const machine = await client.machines.waitUntilReady(id, {
                    timeout: timeoutMs,
                });
                return toMachineInfo(machine);
            }
            catch (err) {
                throw fail(`wait for machine ${id} to be ready`, err);
            }
        },
        async getMachine(idOrName) {
            try {
                // The SDK's machines.get accepts a machine id or name.
                const machine = await client.machines.get(idOrName);
                return toMachineInfo(machine);
            }
            catch (err) {
                if (isNotFound(err))
                    throw notFound(idOrName, err);
                throw fail(`get machine ${idOrName}`, err);
            }
        },
        async listMachines(labels) {
            try {
                const machines = await client.machines.list({ labels });
                return Array.from(machines, toMachineInfo);
            }
            catch (err) {
                throw fail("list machines", err);
            }
        },
        async deleteMachine(id) {
            try {
                await client.machines.delete(id);
            }
            catch (err) {
                throw fail(`delete machine ${id}`, err);
            }
        },
        async forkMachine(id, params) {
            try {
                const forkParams = {
                    name: params.name,
                    ...(params.labels !== undefined ? { labels: params.labels } : {}),
                    ...(params.deleteAfterSeconds !== undefined
                        ? { deleteAfter: params.deleteAfterSeconds }
                        : {}),
                };
                const machine = await client.machines.fork(id, forkParams);
                return toMachineInfo(machine);
            }
            catch (err) {
                throw fail(`fork machine ${id}`, err);
            }
        },
        async exec(id, command, opts = {}) {
            try {
                if (opts.stdin !== undefined) {
                    return await execWithStdin(client, id, command, opts.stdin, opts.timeoutMs);
                }
                const params = { command: ["bash", "-lc", command] };
                if (opts.timeoutMs !== undefined)
                    params.timeout = opts.timeoutMs;
                const result = await client.machines.exec(id, params);
                return {
                    stdout: result.stdout,
                    stderr: result.stderr,
                    exitCode: result.exitCode,
                };
            }
            catch (err) {
                throw fail(`exec in machine ${id}`, err);
            }
        },
        async createCheckpoint(id, name) {
            try {
                await client.machines.checkpoints.create(id, name);
            }
            catch (err) {
                throw fail(`create checkpoint ${name} for machine ${id}`, err);
            }
        },
        async createSnapshot(machineId, name) {
            try {
                await client.snapshots.create(machineId, name);
            }
            catch (err) {
                throw fail(`create snapshot ${name} of machine ${machineId}`, err);
            }
        },
        async setIdleTimeouts(id, t) {
            try {
                await client.machines.setAutoSuspendTimeout(id, t.suspendSeconds);
                await client.machines.setAutoHibernateTimeout(id, t.hibernateSeconds);
            }
            catch (err) {
                throw fail(`set idle timeouts on machine ${id}`, err);
            }
        },
        async getEgressAllow(id) {
            try {
                const machine = await client.machines.get(id);
                return machine.egressAllow ?? [];
            }
            catch (err) {
                throw fail(`get egress allowlist for machine ${id}`, err);
            }
        },
        async setEgressAllow(id, entries) {
            try {
                return await client.machines.setEgressAllow(id, entries);
            }
            catch (err) {
                throw fail(`set egress allowlist for machine ${id}`, err);
            }
        },
        async listSecrets() {
            try {
                const secrets = await client.secrets.list();
                return secrets.map((secret) => ({
                    name: secret.name,
                    scope: secret.scope,
                    domains: [...secret.domains],
                    boundMachines: secret.boundMachines,
                    replaceIn: [...secret.replaceIn],
                }));
            }
            catch (err) {
                throw fail("list secrets", err);
            }
        },
        async getMachineLimit() {
            try {
                const limit = await client.orgs.getMachineLimit();
                return {
                    maxVms: limit.maxVms,
                    vmCount: limit.vmCount,
                    orgName: limit.orgName,
                    isOwner: limit.isOwner,
                };
            }
            catch (err) {
                throw fail("get machine limit", err);
            }
        },
        async close() {
            try {
                await client.close();
            }
            catch (err) {
                throw fail("close boxd client", err);
            }
        },
    };
}
//# sourceMappingURL=boxd.js.map