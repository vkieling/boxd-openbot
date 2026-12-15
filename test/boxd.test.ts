import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	type Machine,
	type MachineCreateFromImageParams,
	type MachineCreateFromSnapshotParams,
	type MachineSource,
	NotFoundError,
} from "@boxd-sh/sdk";
import {
	createParams,
	ensureInMachineHints,
	isNotFound,
	MachineNotFoundError,
	notFound,
	toMachineInfo,
} from "../src/boxd.ts";
import { type CreateMachineParams, SIZES } from "../src/types.ts";
import { FakeBoxd } from "./fake.ts";

const GIB = 1024 ** 3;

function sdkMachine(overrides: Partial<Machine> = {}): Machine {
	const base = {
		id: "vm-1",
		name: "demo",
		status: "running",
		resources: { vcpu: 2, memoryBytes: 8 * GIB, diskBytes: 100 * GIB },
		labels: { app: "openbot" },
		access: {
			sshPort: null,
			domain: "boxd.sh",
			url: "https://demo.boxd.sh",
			desktopUrl: "",
			customDomains: [],
		},
		region: "fra",
		deleteAt: null,
		source: null as MachineSource | null,
	};
	return { ...base, ...overrides } as Machine;
}

describe("toMachineInfo", () => {
	test("standalone machine", () => {
		const info = toMachineInfo(sdkMachine());
		assert.deepEqual(info, {
			id: "vm-1",
			name: "demo",
			status: "running",
			region: "fra",
			vcpu: 2,
			memoryBytes: 8 * GIB,
			labels: { app: "openbot" },
			url: "https://demo.boxd.sh",
			sshAlias: "demo.boxd",
			deleteAt: null,
			source: "standalone",
		});
	});

	test("fork source and delete deadline", () => {
		const deleteAt = new Date("2026-12-31T00:00:00Z");
		const info = toMachineInfo(
			sdkMachine({
				name: "fork-1",
				source: { kind: "fork", name: "base", version: null, id: "vm-0" },
				deleteAt,
			}),
		);
		assert.equal(info.source, "fork/base");
		assert.equal(info.deleteAt, deleteAt);
		assert.equal(info.sshAlias, "fork-1.boxd");
	});

	test("snapshot source and url fallback when access.url is empty", () => {
		const info = toMachineInfo(
			sdkMachine({
				name: "restored",
				access: {
					sshPort: null,
					domain: "boxd.sh",
					url: "",
					desktopUrl: "",
					customDomains: [],
				},
				source: { kind: "snapshot", name: "base", version: 3, id: null },
				region: null,
			}),
		);
		assert.equal(info.source, "snapshot/base");
		assert.equal(info.url, "https://restored.boxd.sh");
		assert.equal(info.region, null);
	});
});

describe("isNotFound / notFound", () => {
	test("recognises SDK and local not-found errors", () => {
		const sdkErr = new NotFoundError("no such machine");
		const localErr = notFound("vm-9");
		assert.ok(localErr instanceof MachineNotFoundError);
		assert.ok(localErr instanceof Error);
		assert.match(localErr.message, /vm-9/);
		assert.equal(isNotFound(sdkErr), true);
		assert.equal(isNotFound(localErr), true);
	});

	test("keeps cause on local not-found error", () => {
		const cause = new Error("underlying");
		const err = notFound("vm-9", cause);
		assert.equal(err.cause, cause);
	});

	test("rejects other values", () => {
		assert.equal(isNotFound(new Error("boom")), false);
		assert.equal(isNotFound(null), false);
		assert.equal(isNotFound(undefined), false);
		assert.equal(isNotFound("not found"), false);
	});
});

describe("createParams", () => {
	test("maps every size through SIZES", () => {
		for (const [label, size] of Object.entries(SIZES)) {
			const params = createParams({
				name: "m",
				size: label as CreateMachineParams["size"],
				labels: { app: "openbot" },
			}) as MachineCreateFromImageParams;
			assert.equal(params.name, "m");
			assert.deepEqual(params.labels, { app: "openbot" });
			assert.deepEqual(params.config, {
				vcpu: size.vcpu,
				memory: size.memory,
			});
			assert.equal("fromSnapshot" in params, false);
		}
	});

	test("omits config when no size is given", () => {
		const params = createParams({
			name: "m",
			labels: {},
		}) as MachineCreateFromImageParams;
		assert.equal(params.config, undefined);
	});

	test("passes deleteAfter in seconds", () => {
		const params = createParams({
			name: "m",
			labels: {},
			deleteAfterSeconds: 3600,
		}) as MachineCreateFromImageParams;
		assert.equal(params.deleteAfter, 3600);
		assert.equal(params.deleteAfterCron, undefined);
	});

	test("passes deleteAfterCron", () => {
		const params = createParams({
			name: "m",
			labels: {},
			deleteAfterCron: "0 18 * * *",
		}) as MachineCreateFromImageParams;
		assert.equal(params.deleteAfterCron, "0 18 * * *");
		assert.equal(params.deleteAfter, undefined);
	});

	test("fromSnapshot omits config even when size is given", () => {
		const params = createParams({
			name: "m",
			size: "4x16",
			fromSnapshot: "base",
			labels: { app: "openbot" },
			deleteAfterSeconds: 60,
		}) as MachineCreateFromSnapshotParams;
		assert.equal(params.fromSnapshot, "base");
		assert.equal(params.config, undefined);
		assert.equal(params.deleteAfter, 60);
		assert.deepEqual(params.labels, { app: "openbot" });
	});

	test("rejects both delete options together", () => {
		assert.throws(
			() =>
				createParams({
					name: "m",
					labels: {},
					deleteAfterSeconds: 10,
					deleteAfterCron: "0 18 * * *",
				}),
			/mutually exclusive/,
		);
	});
});

describe("FakeBoxd", () => {
	test("create → starting, waitUntilReady → running, get by id or name", async () => {
		const fake = new FakeBoxd();
		const created = await fake.createMachine({
			name: "demo",
			size: "4x16",
			labels: { app: "openbot" },
			deleteAfterSeconds: 120,
		});
		assert.equal(created.status, "starting");
		assert.equal(created.vcpu, 4);
		assert.equal(created.memoryBytes, 16 * GIB);
		assert.equal(created.url, "https://demo.boxd.sh");
		assert.equal(created.sshAlias, "demo.boxd");
		assert.equal(created.source, "standalone");
		assert.ok(created.deleteAt instanceof Date);

		assert.equal((await fake.getMachine(created.id)).name, "demo");
		assert.equal((await fake.getMachine("demo")).id, created.id);

		const ready = await fake.waitUntilReady(created.id, 5000);
		assert.equal(ready.status, "running");
		assert.equal((await fake.getMachine(created.id)).status, "running");
	});

	test("create fromSnapshot records snapshot source and ignores size", async () => {
		const fake = new FakeBoxd();
		const machine = await fake.createMachine({
			name: "restored",
			size: "8x32",
			fromSnapshot: "base",
			labels: {},
		});
		assert.equal(machine.source, "snapshot/base");
		assert.equal(machine.vcpu, null);
		assert.equal(machine.memoryBytes, null);
	});

	test("getMachine throws a not-found error isNotFound recognises", async () => {
		const fake = new FakeBoxd();
		await assert.rejects(
			() => fake.getMachine("missing"),
			(err: unknown) => {
				assert.equal(isNotFound(err), true);
				assert.match((err as Error).message, /missing/);
				return true;
			},
		);
	});

	test("listMachines filters by labels", async () => {
		const fake = new FakeBoxd();
		await fake.createMachine({
			name: "a",
			labels: { app: "openbot", env: "prod" },
		});
		await fake.createMachine({ name: "b", labels: { app: "other" } });
		await fake.createMachine({
			name: "c",
			size: "1x4",
			labels: { app: "openbot", env: "dev" },
		});
		const matches = await fake.listMachines({ app: "openbot" });
		assert.deepEqual(matches.map((m) => m.name).sort(), ["a", "c"]);
		const none = await fake.listMachines({ app: "nope" });
		assert.deepEqual(none, []);
	});

	test("fork copies labels, merges overrides and sets fork source", async () => {
		const fake = new FakeBoxd();
		const source = await fake.createMachine({
			name: "base",
			size: "2x8",
			labels: { app: "openbot", env: "prod" },
		});
		const fork = await fake.forkMachine(source.id, {
			name: "fork-1",
			labels: { env: "staging", role: "test" },
			deleteAfterSeconds: 300,
		});
		assert.notEqual(fork.id, source.id);
		assert.equal(fork.status, "starting");
		assert.equal(fork.source, "fork/base");
		assert.equal(fork.vcpu, 2);
		assert.equal(fork.memoryBytes, 8 * GIB);
		assert.equal(fork.url, "https://fork-1.boxd.sh");
		assert.deepEqual(fork.labels, {
			app: "openbot",
			env: "staging",
			role: "test",
		});
		// Source untouched.
		assert.deepEqual((await fake.getMachine(source.id)).labels, {
			app: "openbot",
			env: "prod",
		});
	});

	test("delete removes the machine", async () => {
		const fake = new FakeBoxd();
		const machine = await fake.createMachine({ name: "gone", labels: {} });
		await fake.deleteMachine(machine.id);
		assert.equal(fake.machines.size, 0);
		await assert.rejects(
			() => fake.getMachine(machine.id),
			(err: unknown) => isNotFound(err),
		);
	});

	test("exec default responder, onExec, and stdin privacy", async () => {
		const fake = new FakeBoxd();
		const machine = await fake.createMachine({ name: "box", labels: {} });

		const empty = await fake.exec(machine.id, "true");
		assert.deepEqual(empty, { stdout: "", stderr: "", exitCode: 0 });

		const seen: { id: string; command: string; stdin?: string }[] = [];
		fake.onExec = (id, command, stdin) => {
			seen.push({ id, command, stdin });
			return { stdout: `out:${command}`, stderr: "warn", exitCode: 3 };
		};
		const secret = "super-secret-stdin-value";
		const result = await fake.exec(machine.id, "cat", {
			stdin: secret,
			timeoutMs: 2500,
		});
		assert.deepEqual(result, {
			stdout: "out:cat",
			stderr: "warn",
			exitCode: 3,
		});
		assert.deepEqual(seen, [{ id: machine.id, command: "cat", stdin: secret }]);

		const execCall = fake.calls.filter((c) => c.method === "exec").at(-1);
		assert.ok(execCall);
		assert.equal(execCall.args[0], machine.id);
		assert.equal(execCall.args[1], "cat");
		assert.deepEqual(execCall.args[2], {
			timeoutMs: 2500,
			stdinLength: secret.length,
		});
		// The stdin content itself is never recorded in calls.
		assert.equal(JSON.stringify(fake.calls).includes(secret), false);
	});

	test("failNext rejects exactly the next matching call", async () => {
		const fake = new FakeBoxd();
		const boom = new Error("transient");
		fake.failNext("createMachine", boom);
		await assert.rejects(
			() => fake.createMachine({ name: "x", labels: {} }),
			(err: unknown) => err === boom,
		);
		const machine = await fake.createMachine({ name: "x", labels: {} });
		assert.equal(machine.name, "x");
		// Failed attempt is still recorded.
		assert.equal(
			fake.calls.filter((c) => c.method === "createMachine").length,
			2,
		);
	});

	test("records checkpoint, snapshot, idle timeouts and close calls", async () => {
		const fake = new FakeBoxd();
		const machine = await fake.createMachine({ name: "box", labels: {} });
		await fake.createCheckpoint(machine.id, "cp-1");
		await fake.createSnapshot(machine.id, "snap-1");
		await fake.setIdleTimeouts(machine.id, {
			suspendSeconds: 300,
			hibernateSeconds: 3600,
		});
		await fake.close();
		assert.deepEqual(fake.checkpoints, [
			{ machineId: machine.id, name: "cp-1" },
		]);
		assert.deepEqual(fake.snapshots, [
			{ machineId: machine.id, name: "snap-1" },
		]);
		assert.equal(fake.closed, true);
		assert.deepEqual(
			fake.calls.map((c) => c.method),
			[
				"createMachine",
				"createCheckpoint",
				"createSnapshot",
				"setIdleTimeouts",
				"close",
			],
		);
	});
});

describe("ensureInMachineHints", () => {
	const files: Record<string, string> = {
		"/etc/boxd/vm_id": "vm-123",
		"/etc/boxd/vm_name": "kind-foam",
	};
	const read = (p: string) => files[p];

	test("fills BOXD_VM_ID/NAME from /etc/boxd when missing", () => {
		const env: NodeJS.ProcessEnv = {};
		ensureInMachineHints(env, read);
		assert.equal(env.BOXD_VM_ID, "vm-123");
		assert.equal(env.BOXD_VM_NAME, "kind-foam");
	});

	test("leaves the environment alone with an API key or existing hints", () => {
		const withKey: NodeJS.ProcessEnv = { BOXD_API_KEY: "k" };
		ensureInMachineHints(withKey, read);
		assert.equal(withKey.BOXD_VM_ID, undefined);
		const withHint: NodeJS.ProcessEnv = { BOXD_VM_ID: "other" };
		ensureInMachineHints(withHint, read);
		assert.equal(withHint.BOXD_VM_ID, "other");
	});

	test("does nothing outside a boxd machine", () => {
		const env: NodeJS.ProcessEnv = {};
		ensureInMachineHints(env, () => undefined);
		assert.deepEqual(env, {});
	});
});
