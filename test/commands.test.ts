import assert from "node:assert/strict";
import { test } from "node:test";
import { parseArgs } from "../src/args.ts";
import { run as runBake } from "../src/commands/bake.ts";
import { run as runCreate } from "../src/commands/create.ts";
import { run as runDestroy } from "../src/commands/destroy.ts";
import { boxdOnlyEgress, deps, run as runFork } from "../src/commands/fork.ts";
import { run as runList } from "../src/commands/list.ts";
import { run as runLogs } from "../src/commands/logs.ts";
import { run as runSignin } from "../src/commands/signin.ts";
import { run as runStatus } from "../src/commands/status.ts";
import {
	OPENBOT_STATUS_COMMAND,
	PROBE_OPENBOT_COMMAND,
	RESTART_OPENBOT_COMMAND,
} from "../src/openbot.ts";
import { type ExecOutput, LABELS, type MachineInfo } from "../src/types.ts";
import { FakeBoxd } from "./fake.ts";
import {
	allOutput,
	makeContext,
	methodNames,
	parsed,
	withFastPolling,
} from "./helpers.ts";

const SIGNED_IN_STATUS = `OpenBot 0.89.0
Account: user@example.com
Server: boxd-kind-foam (online)
Memory: 3045 MiB free of 3544 MiB (ok)
Turns at the same time: at most 2
`;

const SIGNED_OUT_STATUS = `OpenBot 0.89.0
Account: signed out. Sign in with: openbot login
Server: boxd-kind-foam (online)
`;

const READY_STATUS = `OpenBot 0.89.0
Account: signed out. Sign in with: openbot login
Server: unconfigured
`;

const LOADING_STATUS = `OpenBot 0.89.0
Account: loading
Server: loading
`;

const ERROR_STATUS = `OpenBot 0.89.0
Account: signed out. Sign in with: openbot login
Server: boxd-kind-foam (error)
`;

function ok(stdout = ""): ExecOutput {
	return { stdout, stderr: "", exitCode: 0 };
}

function installExecHandler(
	fake: FakeBoxd,
	options: {
		hasOpenbot?: boolean;
		status?: string;
		installExit?: number;
		installStdout?: string;
		installStderr?: string;
	} = {},
): { stdins: Array<string | undefined> } {
	const stdins: Array<string | undefined> = [];
	fake.onExec = (_id: string, command: string, stdin?: string): ExecOutput => {
		if (command === PROBE_OPENBOT_COMMAND) {
			return ok(options.hasOpenbot ? "yes\n" : "no\n");
		}
		if (command === OPENBOT_STATUS_COMMAND) {
			return ok(options.status ?? SIGNED_OUT_STATUS);
		}
		if (command.includes("install-server.sh")) {
			stdins.push(stdin);
			return {
				stdout: options.installStdout ?? "installed\n",
				stderr: options.installStderr ?? "",
				exitCode: options.installExit ?? 0,
			};
		}
		return ok();
	};
	return { stdins };
}

async function seedMachine(
	fake: FakeBoxd,
	name = "demo-openbot",
	options: {
		size?: "1x4" | "2x8" | "4x16" | "8x32";
		labels?: Record<string, string>;
	} = {},
): Promise<MachineInfo> {
	const created = await fake.createMachine({
		name,
		size: options.size ?? "2x8",
		labels: options.labels ?? { ...LABELS },
	});
	const stored = fake.machines.get(created.id);
	assert.ok(stored);
	stored.status = "running";
	fake.calls.length = 0;
	return stored;
}

function execCalls(
	fake: FakeBoxd,
): Array<[string, string, Record<string, unknown>]> {
	return fake.calls
		.filter((call) => call.method === "exec")
		.map((call) => call.args as [string, string, Record<string, unknown>]);
}

test("create runs the steps in order with labels and checkpoints", async () => {
	const fake = new FakeBoxd();
	installExecHandler(fake);
	const ctx = makeContext({ fake });

	const code = await runCreate(ctx, parsed("create", "demo-openbot"));
	assert.equal(code, 0);
	assert.deepEqual(methodNames(fake), [
		"createMachine",
		"waitUntilReady",
		"exec",
		"createCheckpoint",
		"exec",
		"exec",
		"createCheckpoint",
	]);

	const machine = [...fake.machines.values()][0];
	assert.ok(machine);
	const createArgs = fake.calls[0]?.args[0] as Record<string, unknown>;
	assert.equal(createArgs.fromSnapshot, undefined);
	assert.deepEqual(createArgs, {
		name: "demo-openbot",
		size: "2x8",
		labels: { ...LABELS },
	});
	assert.deepEqual(fake.calls[1]?.args, [machine.id, 120_000]);
	assert.deepEqual(fake.checkpoints, [
		{ machineId: machine.id, name: "pre-openbot" },
		{ machineId: machine.id, name: "openbot-installed" },
	]);

	const execs = execCalls(fake);
	assert.equal(execs.length, 3);
	assert.equal(execs[0]?.[1], PROBE_OPENBOT_COMMAND);
	assert.match(execs[1]?.[1] ?? "", /install-server\.sh/);
	assert.match(execs[1]?.[1] ?? "", /sudo bash -s$/);
	assert.equal(execs[2]?.[1], OPENBOT_STATUS_COMMAND);

	const outText = ctx.out.join("\n");
	assert.match(
		outText,
		/Machine demo-openbot is ready at https:\/\/demo-openbot\.boxd\.sh\./,
	);
	assert.match(outText, /1\. ssh demo-openbot\.boxd/);
	assert.match(outText, /2\. sudo openbot login --name demo-openbot/);
	assert.match(outText, /Sign-in emails a one-time code/);
	assert.equal(outText.includes("server list as"), false);
});

test("create --always-on sets idle timeouts and appends cost and delete notes", async () => {
	const fake = new FakeBoxd();
	installExecHandler(fake, { status: SIGNED_IN_STATUS });
	const ctx = makeContext({ fake });

	const code = await runCreate(
		ctx,
		parsed(
			"create",
			"demo-openbot",
			"--size",
			"4x16",
			"--always-on",
			"--delete-after",
			"7d",
		),
	);
	assert.equal(code, 0);
	assert.deepEqual(methodNames(fake), [
		"createMachine",
		"waitUntilReady",
		"setIdleTimeouts",
		"exec",
		"createCheckpoint",
		"exec",
		"exec",
		"createCheckpoint",
	]);

	const machine = [...fake.machines.values()][0];
	assert.ok(machine);
	const createArgs = fake.calls[0]?.args[0] as Record<string, unknown>;
	assert.equal(createArgs.size, "4x16");
	assert.equal(createArgs.deleteAfterSeconds, 7 * 24 * 3600);
	assert.equal(createArgs.deleteAfterCron, undefined);
	assert.deepEqual(fake.calls[2]?.args, [
		machine.id,
		{ suspendSeconds: 0, hibernateSeconds: 0 },
	]);

	const outText = ctx.out.join("\n");
	assert.match(
		outText,
		/Always-on: auto-suspend and auto-hibernate are both disabled \(0\)/,
	);
	assert.match(
		outText,
		/Delete-after: boxd will destroy demo-openbot at '7d' \(wall clock\)\./,
	);
	assert.match(outText, /server list as 'demo-openbot'/);
	assert.match(outText, /Check on the VM: {2}ssh demo-openbot\.boxd/);
});

test("create --delete-after accepts a cron expression and --size=value", async () => {
	const fake = new FakeBoxd();
	installExecHandler(fake);
	const ctx = makeContext({ fake });

	const code = await runCreate(
		ctx,
		parsed(
			"create",
			"demo-openbot",
			"--size=8x32",
			"--delete-after",
			"0 18 * * *",
		),
	);
	assert.equal(code, 0);
	const createArgs = fake.calls[0]?.args[0] as Record<string, unknown>;
	assert.equal(createArgs.size, "8x32");
	assert.equal(createArgs.deleteAfterCron, "0 18 * * *");
	assert.equal(createArgs.deleteAfterSeconds, undefined);
});

test("create from a snapshot skips checkpoints and install when OpenBot is present", async () => {
	const fake = new FakeBoxd();
	installExecHandler(fake, { hasOpenbot: true });
	const ctx = makeContext({ fake });

	const code = await runCreate(
		ctx,
		parsed("create", "demo-openbot", "--from-snapshot", "openbot-template"),
	);
	assert.equal(code, 0);
	assert.deepEqual(methodNames(fake), [
		"createMachine",
		"waitUntilReady",
		"exec",
		"exec",
		"createCheckpoint",
	]);
	const createArgs = fake.calls[0]?.args[0] as Record<string, unknown>;
	assert.deepEqual(createArgs, {
		name: "demo-openbot",
		fromSnapshot: "openbot-template",
		labels: { ...LABELS },
	});
	const execs = execCalls(fake);
	assert.deepEqual(
		execs.map((call) => call[1]),
		[PROBE_OPENBOT_COMMAND, OPENBOT_STATUS_COMMAND],
	);
	const machine = [...fake.machines.values()][0];
	assert.ok(machine);
	assert.deepEqual(fake.checkpoints, [
		{ machineId: machine.id, name: "openbot-installed" },
	]);
	assert.match(
		ctx.out.join("\n"),
		/OpenBot is already installed in this image; skipping the install \(and the pre-openbot checkpoint\)\./,
	);
});

test("create from a snapshot with a claim reruns the installer with the claim on stdin", async () => {
	const fake = new FakeBoxd();
	const handler = installExecHandler(fake, {
		hasOpenbot: true,
		status: SIGNED_IN_STATUS,
	});
	const ctx = makeContext({ fake, env: { OPENBOT_CLAIM: "claim_snap-1" } });

	const code = await runCreate(
		ctx,
		parsed(
			"create",
			"demo-openbot",
			"--from-snapshot",
			"openbot-template",
			"--claim-env",
			"OPENBOT_CLAIM",
		),
	);
	assert.equal(code, 0);
	assert.deepEqual(methodNames(fake), [
		"createMachine",
		"waitUntilReady",
		"exec",
		"createCheckpoint",
		"exec",
		"exec",
		"createCheckpoint",
	]);
	assert.deepEqual(handler.stdins, ["OPENBOT_CLAIM=claim_snap-1\n"]);
	const machine = [...fake.machines.values()][0];
	assert.ok(machine);
	assert.deepEqual(
		fake.checkpoints.map((checkpoint) => checkpoint.name),
		["pre-openbot", "openbot-installed"],
	);
});

test("create --no-checkpoint skips both checkpoints", async () => {
	const fake = new FakeBoxd();
	installExecHandler(fake);
	const ctx = makeContext({ fake });

	const code = await runCreate(
		ctx,
		parsed("create", "demo-openbot", "--no-checkpoint"),
	);
	assert.equal(code, 0);
	assert.deepEqual(methodNames(fake), [
		"createMachine",
		"waitUntilReady",
		"exec",
		"exec",
		"exec",
	]);
	assert.deepEqual(fake.checkpoints, []);
});

test("create validates inputs before touching boxd", async () => {
	const cases: Array<{ args: string[]; pattern: RegExp }> = [
		{
			args: ["create", "demo-openbot", "--claim-file", "f", "--claim-env", "X"],
			pattern: /use only one of --claim-file and --claim-env/,
		},
		{
			args: [
				"create",
				"demo-openbot",
				"--size",
				"2x8",
				"--from-snapshot",
				"snap-one",
			],
			pattern: /--size cannot be combined with --from-snapshot/,
		},
		{
			args: ["create", "demo-openbot", "--size", "3x6"],
			pattern: /unsupported --size/,
		},
		{
			args: ["create", "bad name"],
			pattern: /invalid machine name/,
		},
		{
			args: ["create", "demo-openbot", "--delete-after", "-2h"],
			pattern: /must not start/,
		},
	];
	for (const testCase of cases) {
		const ctx = makeContext();
		const result = parseArgs(testCase.args);
		assert.equal(result.kind, "run");
		if (result.kind !== "run") {
			continue;
		}
		const code = await runCreate(ctx, result.args);
		assert.notEqual(code, 0);
		assert.equal(ctx.boxdCalls, 0);
		assert.match(ctx.err.join("\n"), testCase.pattern);
	}
});

test("create auto-deletes a machine that never becomes ready", async () => {
	const fake = new FakeBoxd();
	installExecHandler(fake);
	fake.failNext("waitUntilReady", new Error("timed out"));
	const ctx = makeContext({ fake });

	const code = await runCreate(ctx, parsed("create", "demo-openbot"));
	assert.equal(code, 1);
	assert.deepEqual(methodNames(fake), [
		"createMachine",
		"waitUntilReady",
		"deleteMachine",
	]);
	const machine = [...fake.machines.values()][0];
	assert.equal(machine, undefined);
	const errText = ctx.err.join("\n");
	assert.match(errText, /did not become ready within 120s: timed out/);
	assert.match(
		errText,
		/removed machine demo-openbot because it never became ready/,
	);
});

test("create leaves a ready machine in place when setup fails later", async () => {
	const fake = new FakeBoxd();
	installExecHandler(fake, {
		installExit: 1,
		installStderr: "installer failed\n",
	});
	const ctx = makeContext({ fake });

	const code = await runCreate(ctx, parsed("create", "demo-openbot"));
	assert.equal(code, 1);
	assert.equal(fake.machines.size, 1);
	assert.equal(methodNames(fake).includes("deleteMachine"), false);
	const errText = ctx.err.join("\n");
	assert.match(errText, /OpenBot install failed on demo-openbot\./);
	assert.match(errText, /has a 'pre-openbot' checkpoint/);
	assert.match(
		errText,
		/boxd machine checkpoint restore demo-openbot pre-openbot -y/,
	);
	assert.match(errText, /boxd-openbot destroy demo-openbot/);
	assert.match(
		errText,
		/The machine demo-openbot \(vm-1\) still exists at https:\/\/demo-openbot\.boxd\.sh\./,
	);
});

test("create reports checkpoint failure and how to destroy without auto-deleting", async () => {
	const fake = new FakeBoxd();
	installExecHandler(fake);
	fake.failNext("createCheckpoint", new Error("checkpoint boom"));
	const ctx = makeContext({ fake });

	const code = await runCreate(ctx, parsed("create", "demo-openbot"));
	assert.equal(code, 1);
	assert.equal(fake.machines.size, 1);
	assert.equal(methodNames(fake).includes("deleteMachine"), false);
	assert.match(ctx.err.join("\n"), /could not save checkpoint 'pre-openbot'/);
	assert.match(ctx.err.join("\n"), /boxd-openbot destroy demo-openbot/);
});

test("create dry-run prints the plan without calling boxd", async () => {
	const ctx = makeContext({ dryRun: true });
	const code = await runCreate(
		ctx,
		parsed("create", "demo-openbot", "--dry-run"),
	);
	assert.equal(code, 0);
	assert.equal(ctx.boxdCalls, 0);
	const outText = ctx.out.join("\n");
	assert.match(
		outText,
		/\[dry-run\] boxd machine new demo-openbot --vcpu 2 --memory 8G --label app=openbot/,
	);
	assert.match(
		outText,
		/\[dry-run\] boxd machine checkpoint save demo-openbot pre-openbot --json/,
	);
	assert.match(
		outText,
		/\[dry-run\] boxd machine exec demo-openbot -- 'curl -fsSL .* \| sudo bash -s'/,
	);
	assert.match(
		outText,
		/\[dry-run\] boxd machine checkpoint save demo-openbot openbot-installed --json/,
	);
	assert.match(outText, /After a real run:/);
	assert.match(
		outText,
		/\(dry-run: none of the commands above were executed\)/,
	);
});

test("fork checks status and forks an unsigned-in source without a warning", async () => {
	const fake = new FakeBoxd();
	const source = await seedMachine(fake, "source-one");
	fake.onExec = (_id: string, command: string) =>
		command === OPENBOT_STATUS_COMMAND ? ok(SIGNED_OUT_STATUS) : ok();
	const ctx = makeContext({ fake });

	const code = await runFork(
		ctx,
		parsed("fork", "source-one", "new-one", "--delete-after", "2h"),
	);
	assert.equal(code, 0);
	assert.deepEqual(methodNames(fake), ["getMachine", "exec", "forkMachine"]);
	assert.deepEqual(fake.calls[0]?.args, ["source-one"]);
	assert.deepEqual(fake.calls[1]?.args, [
		source.id,
		OPENBOT_STATUS_COMMAND,
		{},
	]);
	assert.deepEqual(fake.calls[2]?.args, [
		source.id,
		{
			name: "new-one",
			labels: { ...LABELS },
			deleteAfterSeconds: 7200,
		},
	]);
	assert.equal(
		ctx.err.join("\n").includes("same OpenBot server identity"),
		false,
	);
	const outText = ctx.out.join("\n");
	assert.match(outText, /Machine new-one was forked from source-one/);
	assert.match(
		outText,
		/OpenBot is installed on new-one but not signed in yet\./,
	);
	assert.match(outText, /1\. ssh new-one\.boxd/);
	assert.match(outText, /2\. sudo openbot login --name new-one/);
});

test("fork refuses a signed-in source without --force", async () => {
	const fake = new FakeBoxd();
	const source = await seedMachine(fake, "source-one");
	fake.onExec = (_id: string, command: string) =>
		command === OPENBOT_STATUS_COMMAND ? ok(SIGNED_IN_STATUS) : ok();
	const ctx = makeContext({ fake });

	const code = await runFork(ctx, parsed("fork", "source-one", "new-one"));
	assert.equal(code, 1);
	assert.deepEqual(methodNames(fake), ["getMachine", "exec"]);
	assert.deepEqual(fake.calls[1]?.args, [
		source.id,
		OPENBOT_STATUS_COMMAND,
		{},
	]);
	assert.equal(fake.machines.size, 1);
	const errText = ctx.err.join("\n");
	assert.match(
		errText,
		/refusing to fork source-one: it is signed in to OpenBot as user@example\.com/,
	);
	assert.match(
		errText,
		/signed-in OpenBot server identity \(account session \+ keyring\)/,
	);
	assert.match(errText, /claim to be the same server/);
	assert.match(errText, /boxd-openbot bake <unsigned-server> <snap>/);
	assert.match(errText, /boxd-openbot create <name> --from-snapshot <snap>/);
	assert.match(errText, /--force/);
});

test("fork --force forks a signed-in source and prints the identity warning", async () => {
	const fake = new FakeBoxd();
	const source = await seedMachine(fake, "source-one");
	fake.onExec = (_id: string, command: string) =>
		command === OPENBOT_STATUS_COMMAND ? ok(SIGNED_IN_STATUS) : ok();
	const ctx = makeContext({ fake });

	const code = await runFork(
		ctx,
		parsed("fork", "source-one", "new-one", "--force"),
	);
	assert.equal(code, 0);
	assert.deepEqual(methodNames(fake), ["getMachine", "exec", "forkMachine"]);
	assert.deepEqual(fake.calls[2]?.args, [
		source.id,
		{ name: "new-one", labels: { ...LABELS } },
	]);
	const errText = ctx.err.join("\n");
	assert.match(errText, /same OpenBot server identity/);
	assert.match(errText, /both are signed in as the same server/);
	assert.match(errText, /sudo openbot logout/);
	assert.match(
		ctx.out.join("\n"),
		/Machine new-one was forked from source-one/,
	);
});

test("fork treats a source without OpenBot as a plain machine fork", async () => {
	const fake = new FakeBoxd();
	const source = await seedMachine(fake, "source-one");
	fake.onExec = () => ({
		stdout: "",
		stderr: "bash: line 1: openbot: command not found\n",
		exitCode: 127,
	});
	const ctx = makeContext({ fake });

	const code = await runFork(ctx, parsed("fork", "source-one", "new-one"));
	assert.equal(code, 0);
	assert.deepEqual(methodNames(fake), ["getMachine", "exec", "forkMachine"]);
	assert.deepEqual(fake.calls[2]?.args, [
		source.id,
		{ name: "new-one", labels: { ...LABELS } },
	]);
	assert.match(ctx.out.join("\n"), /plain machine fork/);
	assert.equal(ctx.err.join("\n").includes("warning: a fork copies"), false);
});

test("fork refuses an undeterminable status unless --force is given", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake, "source-one");
	fake.failNext("exec", new Error("exec connection failed"));
	const ctx = makeContext({ fake });

	const code = await runFork(ctx, parsed("fork", "source-one", "new-one"));
	assert.equal(code, 1);
	assert.deepEqual(methodNames(fake), ["getMachine", "exec"]);
	const errText = ctx.err.join("\n");
	assert.match(
		errText,
		/could not determine whether it is signed in to OpenBot/,
	);
	assert.match(errText, /exec connection failed/);
	assert.match(errText, /--force/);
	assert.equal(fake.machines.size, 1);

	const forcedFake = new FakeBoxd();
	const forcedSource = await seedMachine(forcedFake, "source-one");
	forcedFake.failNext("exec", new Error("exec connection failed"));
	const forcedCtx = makeContext({ fake: forcedFake });
	const forcedCode = await runFork(
		forcedCtx,
		parsed("fork", "source-one", "new-one", "--force"),
	);
	assert.equal(forcedCode, 0);
	assert.deepEqual(methodNames(forcedFake), [
		"getMachine",
		"exec",
		"forkMachine",
	]);
	assert.deepEqual(forcedFake.calls[2]?.args, [
		forcedSource.id,
		{ name: "new-one", labels: { ...LABELS } },
	]);
	assert.match(forcedCtx.err.join("\n"), /same OpenBot server identity/);
});

test("fork without --delete-after omits the timeout and rejects cron", async () => {
	const fake = new FakeBoxd();
	const source = await seedMachine(fake, "source-one");
	fake.onExec = () => ok(SIGNED_OUT_STATUS);
	const ctx = makeContext({ fake });
	const code = await runFork(ctx, parsed("fork", "source-one", "new-one"));
	assert.equal(code, 0);
	assert.deepEqual(fake.calls[2]?.args, [
		source.id,
		{ name: "new-one", labels: { ...LABELS } },
	]);

	const dryCtx = makeContext({ dryRun: true });
	const cronCode = await runFork(
		dryCtx,
		parsed("fork", "source-one", "new-one", "--delete-after", "0 18 * * *"),
	);
	assert.equal(cronCode, 1);
	assert.equal(dryCtx.boxdCalls, 0);
	assert.match(dryCtx.err.join("\n"), /not a cron expression/);
});

test("fork dry-run checks status and forks without calling boxd", async () => {
	const ctx = makeContext({ dryRun: true });
	const code = await runFork(ctx, parsed("fork", "source-one", "new-one"));
	assert.equal(code, 0);
	assert.equal(ctx.boxdCalls, 0);
	const outText = ctx.out.join("\n");
	assert.match(
		outText,
		/\[dry-run\] boxd machine exec source-one -- 'sudo openbot status'/,
	);
	assert.match(outText, /\[dry-run\] boxd machine fork source-one new-one/);
	assert.equal(outText.includes("login --claim"), false);
});

test("fork dry-run with a claim prints the redacted login and verifies", async () => {
	const ctx = makeContext({ dryRun: true, env: { X: "secret123" } });
	const code = await runFork(
		ctx,
		parsed("fork", "source-one", "new-one", "--claim-env", "X", "--dry-run"),
	);
	assert.equal(code, 0);
	assert.equal(ctx.boxdCalls, 0);
	const outText = ctx.out.join("\n");
	assert.match(
		outText,
		/\[dry-run\] boxd machine exec source-one -- 'sudo openbot status'/,
	);
	assert.match(outText, /\[dry-run\] boxd machine fork source-one new-one/);
	assert.match(
		outText,
		/\[dry-run\] printf '%s\\n' '<redacted>' \| boxd machine exec new-one -- 'sudo -u openbot -H openbot login --claim --name new-one'/,
	);
	assert.match(
		outText,
		/\[dry-run\] boxd machine exec new-one -- 'sudo openbot status'/,
	);
	assert.equal(allOutput(ctx).join("\n").includes("secret123"), false);
});

test("boxdOnlyEgress adds boxd hosts and the configured boxd API hosts", () => {
	assert.deepEqual(boxdOnlyEgress({}), ["boxd.sh", "*.boxd.sh"]);
	assert.deepEqual(
		boxdOnlyEgress({
			BOXD_BASE_URL: "https://api.boxd.test/v1",
			BOXD_API_URL: "https://console.boxd.test",
		}),
		["boxd.sh", "*.boxd.sh", "api.boxd.test", "console.boxd.test"],
	);
	assert.deepEqual(boxdOnlyEgress({ BOXD_BASE_URL: "https://boxd.sh" }), [
		"boxd.sh",
		"*.boxd.sh",
	]);
});

test("fork --reidentify isolates egress, resets the copy identity and signs it in", async () => {
	const fake = new FakeBoxd();
	const source = await seedMachine(fake, "source-one");
	await fake.setEgressAllow(source.id, ["api.example.com"]);
	fake.calls.length = 0;
	const observed: Array<{ id: string; command: string; stdin?: string }> = [];
	let egressAtCleanup: string[] | undefined;
	let copyStatusPolls = 0;
	let loggedIn = false;
	fake.onExec = (id: string, command: string, stdin?: string): ExecOutput => {
		observed.push({ id, command, stdin });
		if (command.includes("OPENBOT_REIDENTIFY")) {
			egressAtCleanup = [...(fake.egressAllow.get(id) ?? [])];
			return ok(SIGNED_OUT_STATUS);
		}
		if (command === RESTART_OPENBOT_COMMAND) {
			return ok();
		}
		if (command.includes("login --claim")) {
			loggedIn = true;
			return ok("signed in\n");
		}
		if (command === OPENBOT_STATUS_COMMAND) {
			if (id === source.id || loggedIn) {
				return ok(SIGNED_IN_STATUS);
			}
			copyStatusPolls += 1;
			if (copyStatusPolls === 1) {
				return ok(LOADING_STATUS);
			}
			if (copyStatusPolls === 2) {
				return ok(ERROR_STATUS);
			}
			return ok(READY_STATUS);
		}
		return ok();
	};
	const ctx = makeContext({
		fake,
		env: {
			X: "claim_reid-1",
			BOXD_BASE_URL: "https://api.boxd.test/v1",
			BOXD_API_URL: "https://console.boxd.test",
		},
	});

	const code = await withFastPolling(() =>
		runFork(
			ctx,
			parsed(
				"fork",
				"source-one",
				"new-one",
				"--reidentify",
				"--claim-env",
				"X",
			),
		),
	);
	assert.equal(code, 0);
	const copy = [...fake.machines.values()].find(
		(machine) => machine.name === "new-one",
	);
	assert.ok(copy);
	assert.notEqual(copy.id, source.id);
	const expectedBoxdOnly = [
		"boxd.sh",
		"*.boxd.sh",
		"api.boxd.test",
		"console.boxd.test",
	];
	assert.deepEqual(methodNames(fake), [
		"getMachine",
		"getEgressAllow",
		"setEgressAllow",
		"forkMachine",
		"setEgressAllow",
		"exec",
		"setEgressAllow",
		"exec",
		"exec",
		"exec",
		"exec",
		"exec",
		"exec",
		"exec",
		"exec",
		"exec",
	]);
	assert.equal(copyStatusPolls, 5);
	assert.deepEqual(fake.calls[0]?.args, ["source-one"]);
	assert.deepEqual(fake.calls[1]?.args, [source.id]);
	assert.deepEqual(fake.calls[2]?.args, [source.id, expectedBoxdOnly]);
	assert.deepEqual(fake.calls[3]?.args, [
		source.id,
		{ name: "new-one", labels: { ...LABELS } },
	]);
	assert.deepEqual(fake.calls[4]?.args, [source.id, ["api.example.com"]]);

	// The fork inherited the blocking egress list, and both machines end with
	// the source's original allowlist.
	assert.deepEqual(egressAtCleanup, expectedBoxdOnly);
	assert.deepEqual(fake.egressAllow.get(source.id), ["api.example.com"]);
	assert.deepEqual(fake.egressAllow.get(copy.id), ["api.example.com"]);

	const cleanupCall = fake.calls[5];
	assert.equal(cleanupCall?.args[0], copy.id);
	const script = cleanupCall?.args[1] as string;
	assert.match(script, /^sudo bash -s/);
	assert.match(script, /systemctl stop openbot/);
	assert.match(script, /D=\/var\/lib\/openbot\/\.config\/OpenBot/);
	assert.match(script, /B=\/var\/lib\/openbot\/identity-from-source-one/);
	assert.match(script, /install -d -o openbot -g openbot -m 700/);
	for (const file of [
		"openbot-team-server-v2.json",
		"openbot-central-auth-v1.bin",
		"openbot-analytics-install-id-v1.json",
	]) {
		assert.ok(script.includes(file), `cleanup script should mention ${file}`);
		assert.match(
			script,
			new RegExp(
				`if \\[ -e "\\$D/${file.replaceAll(".", "\\.")}" \\]; then mv -f "\\$D/${file.replaceAll(".", "\\.")}" "\\$B/${file.replaceAll(".", "\\.")}"; fi`,
			),
		);
	}
	assert.match(script, /rm -f \/etc\/machine-id \/var\/lib\/dbus\/machine-id/);
	assert.match(script, /systemd-machine-id-setup/);
	assert.match(script, /ln -sf \/etc\/machine-id \/var\/lib\/dbus\/machine-id/);
	assert.match(script, /systemctl restart systemd-journald/);
	assert.match(script, /systemctl start openbot/);
	assert.match(script, /openbot status/);
	assert.match(script, /-lt 60/);
	assert.ok(
		script.indexOf("openbot logout") > -1 &&
			script.indexOf("openbot logout") < script.indexOf("mv -f"),
	);
	assert.equal(script.includes("flight-check"), false);

	assert.deepEqual(fake.calls[6]?.args, [copy.id, ["api.example.com"]]);
	assert.deepEqual(fake.calls[7]?.args, [copy.id, RESTART_OPENBOT_COMMAND, {}]);
	for (let poll = 8; poll <= 12; poll += 1) {
		assert.deepEqual(fake.calls[poll]?.args, [
			copy.id,
			OPENBOT_STATUS_COMMAND,
			{},
		]);
	}
	const loginCall = fake.calls[13];
	assert.equal(loginCall?.args[0], copy.id);
	assert.notEqual(loginCall?.args[0], source.id);
	assert.equal(
		loginCall?.args[1],
		"sudo -u openbot -H openbot login --claim --name new-one",
	);
	const meta = loginCall?.args[2] as Record<string, unknown>;
	assert.equal(meta.stdinLength, "claim_reid-1\n".length);
	assert.equal("stdin" in meta, false);
	assert.deepEqual(fake.calls[14]?.args, [copy.id, OPENBOT_STATUS_COMMAND, {}]);
	assert.deepEqual(fake.calls[15]?.args, [
		source.id,
		OPENBOT_STATUS_COMMAND,
		{},
	]);

	const outText = ctx.out.join("\n");
	assert.match(outText, /Machine new-one was forked from source-one/);
	assert.match(outText, /The agents, chats and files were copied/);
	assert.match(outText, /new server appears in the OpenBot app as 'new-one'/);
	assert.match(outText, /Source source-one - sudo openbot status:/);
	assert.match(outText, /Copy new-one - sudo openbot status:/);
	assert.match(outText, /still signed in and online/);

	assert.equal(allOutput(ctx).join("\n").includes("claim_reid-1"), false);
	assert.equal(JSON.stringify(fake.calls).includes("claim_reid-1"), false);
	const loginObserved = observed.find((entry) =>
		entry.command.includes("login --claim"),
	);
	assert.ok(loginObserved);
	assert.equal(loginObserved.id, copy.id);
	assert.equal(loginObserved.stdin, "claim_reid-1\n");
	for (const entry of observed) {
		assert.equal(entry.command.includes("claim_reid-1"), false);
		if (entry !== loginObserved) {
			assert.equal(entry.stdin, undefined);
		}
	}
});

test("fork --reidentify restores the source egress when forkMachine throws", async () => {
	const fake = new FakeBoxd();
	const source = await seedMachine(fake, "source-one");
	await fake.setEgressAllow(source.id, ["api.example.com"]);
	fake.calls.length = 0;
	fake.failNext("forkMachine", new Error("fork quota exceeded"));
	const ctx = makeContext({ fake, env: { X: "claim_reid-2" } });

	const code = await runFork(
		ctx,
		parsed("fork", "source-one", "new-one", "--reidentify", "--claim-env", "X"),
	);
	assert.equal(code, 1);
	assert.deepEqual(methodNames(fake), [
		"getMachine",
		"getEgressAllow",
		"setEgressAllow",
		"forkMachine",
		"setEgressAllow",
	]);
	assert.deepEqual(fake.calls[2]?.args, [source.id, ["boxd.sh", "*.boxd.sh"]]);
	assert.deepEqual(fake.calls[4]?.args, [source.id, ["api.example.com"]]);
	assert.deepEqual(fake.egressAllow.get(source.id), ["api.example.com"]);
	assert.match(ctx.err.join("\n"), /could not fork source-one to new-one/);
	assert.equal(ctx.err.join("\n").includes("claim_reid-2"), false);
});

test("fork --reidentify self-fork guard exits 0 without further calls", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake, "source-one");
	const originalHostname = deps.hostname;
	deps.hostname = () => "new-one";
	try {
		const ctx = makeContext({ fake, env: { X: "claim_reid-3" } });
		const code = await runFork(
			ctx,
			parsed(
				"fork",
				"source-one",
				"new-one",
				"--reidentify",
				"--claim-env",
				"X",
			),
		);
		assert.equal(code, 0);
		assert.deepEqual(methodNames(fake), [
			"getMachine",
			"getEgressAllow",
			"setEgressAllow",
			"forkMachine",
		]);
		assert.deepEqual(ctx.out, []);
		assert.deepEqual(ctx.err, []);
	} finally {
		deps.hostname = originalHostname;
	}
});

test("fork --reidentify refuses without a claim and dry-run makes no calls", async () => {
	const fake = new FakeBoxd();
	const ctx = makeContext({ fake });
	const code = await runFork(
		ctx,
		parsed("fork", "source-one", "new-one", "--reidentify"),
	);
	assert.equal(code, 1);
	assert.equal(ctx.boxdCalls, 0);
	assert.equal(fake.calls.length, 0);
	assert.match(ctx.err.join("\n"), /--reidentify requires a claim/);

	const dryCtx = makeContext({ dryRun: true, env: { X: "claim_reid-4" } });
	const dryCode = await runFork(
		dryCtx,
		parsed(
			"fork",
			"a-openbot",
			"b-openbot",
			"--reidentify",
			"--claim-env",
			"X",
			"--dry-run",
		),
	);
	assert.equal(dryCode, 0);
	assert.equal(dryCtx.boxdCalls, 0);
	const outText = dryCtx.out.join("\n");
	assert.match(
		outText,
		/\[dry-run\] boxd machine egress set a-openbot \["boxd\.sh","\*\.boxd\.sh"\]/,
	);
	assert.match(outText, /\[dry-run\] boxd machine fork a-openbot b-openbot/);
	assert.match(
		outText,
		/\[dry-run\] printf '%s\\n' '<redacted>' \| boxd machine exec b-openbot -- 'sudo -u openbot -H openbot login --claim --name b-openbot'/,
	);
	assert.match(outText, /systemctl stop openbot/);
	assert.match(outText, /identity-from-a-openbot/);
	assert.match(outText, /<redacted>/);
	assert.equal(outText.includes("claim_reid-4"), false);
	assert.match(outText, /timeout 60 openbot logout/);
	assert.match(outText, /systemctl restart openbot/);
	assert.match(outText, /wait until OpenBot is ready for a claim/);

	const dryNoClaim = makeContext({ dryRun: true });
	const dryNoClaimCode = await runFork(
		dryNoClaim,
		parsed("fork", "source-one", "new-one", "--reidentify", "--dry-run"),
	);
	assert.equal(dryNoClaimCode, 1);
	assert.equal(dryNoClaim.boxdCalls, 0);
	assert.match(dryNoClaim.err.join("\n"), /--reidentify requires a claim/);
});

test("fork --reidentify failure after fork reports the copy and identity backup", async () => {
	const fake = new FakeBoxd();
	const source = await seedMachine(fake, "source-one");
	await fake.setEgressAllow(source.id, ["api.example.com"]);
	fake.calls.length = 0;
	fake.onExec = (_id: string, command: string) => {
		if (command.includes("OPENBOT_REIDENTIFY")) {
			return { stdout: "", stderr: "cleanup failed\n", exitCode: 1 };
		}
		return ok();
	};
	const ctx = makeContext({ fake, env: { X: "claim_reid-5" } });

	const code = await runFork(
		ctx,
		parsed("fork", "source-one", "new-one", "--reidentify", "--claim-env", "X"),
	);
	assert.equal(code, 1);
	const copy = [...fake.machines.values()].find(
		(machine) => machine.name === "new-one",
	);
	assert.ok(copy);
	const errText = ctx.err.join("\n");
	assert.match(errText, /cleanup failed/);
	assert.match(
		errText,
		new RegExp(`The copy new-one \\(${copy.id}\\) still exists`),
	);
	assert.match(errText, /Its OpenBot is stopped or offline/);
	assert.match(errText, /\/var\/lib\/openbot\/identity-from-source-one/);
	assert.match(errText, /boxd-openbot destroy new-one/);
	assert.equal(errText.includes("claim_reid-5"), false);
	assert.deepEqual(fake.egressAllow.get(source.id), ["api.example.com"]);
	assert.deepEqual(
		fake.calls
			.filter((call) => call.method === "exec")
			.map((call) => call.args[0]),
		[copy.id],
	);
});

test("fork --reidentify timeout keeps the copy and points to signin with a new claim", async () => {
	const fake = new FakeBoxd();
	const source = await seedMachine(fake, "source-one");
	fake.onExec = (_id: string, command: string) => {
		if (command.includes("OPENBOT_REIDENTIFY")) {
			return ok(SIGNED_OUT_STATUS);
		}
		if (command === RESTART_OPENBOT_COMMAND) {
			return ok();
		}
		if (command === OPENBOT_STATUS_COMMAND) {
			return ok(LOADING_STATUS);
		}
		if (command.includes("login --claim")) {
			throw new Error("login must not run before readiness");
		}
		return ok();
	};
	const ctx = makeContext({ fake, env: { X: "claim_reid_timeout" } });
	const code = await withFastPolling(() =>
		runFork(
			ctx,
			parsed(
				"fork",
				"source-one",
				"new-one",
				"--reidentify",
				"--claim-env",
				"X",
			),
		),
	);
	assert.equal(code, 1);
	const copy = [...fake.machines.values()].find(
		(machine) => machine.name === "new-one",
	);
	assert.ok(copy);
	assert.equal(fake.machines.has(copy.id), true);
	assert.equal(
		methodNames(fake).filter((name) => name === "forkMachine").length,
		1,
	);
	assert.equal(
		fake.calls.some((call) => call.method === "deleteMachine"),
		false,
	);
	assert.equal(
		fake.calls.some(
			(call) =>
				call.method === "exec" &&
				typeof call.args[1] === "string" &&
				call.args[1].includes("login --claim"),
		),
		false,
	);
	// The source is not touched beyond its egress restore.
	assert.equal(
		fake.calls.some(
			(call) => call.method === "exec" && call.args[0] === source.id,
		),
		false,
	);
	const errText = ctx.err.join("\n");
	assert.match(errText, /did not become ready for a claim/);
	assert.match(errText, /new-one .*exists with its old identity removed/);
	assert.match(errText, /only the sign-in is missing/);
	assert.match(errText, /Do not fork again\. Get a NEW claim/);
	assert.match(errText, /boxd-openbot signin new-one --claim-file PATH/);
	assert.equal(allOutput(ctx).join("\n").includes("claim_reid_timeout"), false);
	assert.equal(
		JSON.stringify(fake.calls).includes("claim_reid_timeout"),
		false,
	);
});

test("fork --reidentify claim login failure keeps the copy and points to signin", async () => {
	const fake = new FakeBoxd();
	const source = await seedMachine(fake, "source-one");
	let loginSeen = false;
	fake.onExec = (_id: string, command: string) => {
		if (command.includes("OPENBOT_REIDENTIFY")) {
			return ok(SIGNED_OUT_STATUS);
		}
		if (command === RESTART_OPENBOT_COMMAND) {
			return ok();
		}
		if (command === OPENBOT_STATUS_COMMAND) {
			return ok(READY_STATUS);
		}
		if (command.includes("login --claim")) {
			loginSeen = true;
			return {
				stdout: "login refused\n",
				stderr: "server_claim_invalid\n",
				exitCode: 1,
			};
		}
		return ok();
	};
	const ctx = makeContext({ fake, env: { X: "claim_reid_login_bad" } });
	const code = await withFastPolling(() =>
		runFork(
			ctx,
			parsed(
				"fork",
				"source-one",
				"new-one",
				"--reidentify",
				"--claim-env",
				"X",
			),
		),
	);
	assert.equal(code, 1);
	assert.equal(loginSeen, true);
	const copy = [...fake.machines.values()].find(
		(machine) => machine.name === "new-one",
	);
	assert.ok(copy);
	assert.equal(fake.machines.has(copy.id), true);
	assert.equal(
		methodNames(fake).filter((name) => name === "forkMachine").length,
		1,
	);
	assert.equal(
		fake.calls.some((call) => call.method === "deleteMachine"),
		false,
	);
	assert.equal(
		fake.calls.some(
			(call) => call.method === "exec" && call.args[0] === source.id,
		),
		false,
	);
	const errText = ctx.err.join("\n");
	assert.match(errText, /OpenBot claim sign-in failed on new-one/);
	assert.match(errText, /new-one .*exists with its old identity removed/);
	assert.match(errText, /only the sign-in is missing/);
	assert.match(errText, /Do not fork again\. Get a NEW claim/);
	assert.match(errText, /boxd-openbot signin new-one --claim-file PATH/);
	assert.match(errText, /boxd-openbot signin new-one --claim-env VAR/);
	assert.equal(
		allOutput(ctx).join("\n").includes("claim_reid_login_bad"),
		false,
	);
	assert.equal(
		JSON.stringify(fake.calls).includes("claim_reid_login_bad"),
		false,
	);
});

test("signin refuses an already signed-in server and does not log it out", async () => {
	const fake = new FakeBoxd();
	const machine = await seedMachine(fake, "demo-openbot");
	fake.onExec = () => ok(SIGNED_IN_STATUS);
	const ctx = makeContext({ fake, env: { X: "claim_signin_already" } });

	const code = await runSignin(
		ctx,
		parsed("signin", "demo-openbot", "--claim-env", "X"),
	);
	assert.equal(code, 1);
	assert.deepEqual(methodNames(fake), ["getMachine", "exec"]);
	assert.deepEqual(fake.calls[1]?.args, [
		machine.id,
		OPENBOT_STATUS_COMMAND,
		{},
	]);
	const errText = ctx.err.join("\n");
	assert.match(errText, /already signed in to OpenBot/);
	assert.match(errText, /sudo openbot logout/);
	assert.match(errText, /not done automatically/i);
	assert.equal(
		fake.calls.some(
			(call) =>
				call.method === "exec" &&
				typeof call.args[1] === "string" &&
				call.args[1].includes("login --claim"),
		),
		false,
	);
	assert.equal(
		allOutput(ctx).join("\n").includes("claim_signin_already"),
		false,
	);
});

test("signin waits for 3 ready polls, sends the claim only on stdin and verifies", async () => {
	const fake = new FakeBoxd();
	const machine = await seedMachine(fake, "demo-openbot");
	const observed: Array<{ id: string; command: string; stdin?: string }> = [];
	let statusPolls = 0;
	let loggedIn = false;
	let statusPollsBeforeLogin = -1;
	fake.onExec = (id: string, command: string, stdin?: string): ExecOutput => {
		observed.push({ id, command, stdin });
		if (command.includes("login --claim")) {
			loggedIn = true;
			statusPollsBeforeLogin = statusPolls;
			return {
				stdout: `saw ${stdin ?? ""}\n`,
				stderr: `note ${stdin ?? ""}\n`,
				exitCode: 0,
			};
		}
		if (command === OPENBOT_STATUS_COMMAND) {
			if (loggedIn) {
				return ok(SIGNED_IN_STATUS);
			}
			statusPolls += 1;
			if (statusPolls === 1) {
				return ok(LOADING_STATUS);
			}
			if (statusPolls === 2) {
				return ok(ERROR_STATUS);
			}
			return ok(READY_STATUS);
		}
		return ok();
	};
	const ctx = makeContext({ fake, env: { X: "claim_signin_ok" } });

	const code = await withFastPolling(() =>
		runSignin(ctx, parsed("signin", "demo-openbot", "--claim-env", "X")),
	);
	assert.equal(code, 0);
	// Initial status check (loading) + error + three consecutive ready polls.
	assert.equal(statusPollsBeforeLogin, 5);
	assert.equal(statusPolls, 5);
	const login = observed.find((entry) =>
		entry.command.includes("login --claim"),
	);
	assert.ok(login);
	assert.equal(login.id, machine.id);
	assert.equal(
		login.command,
		"sudo -u openbot -H openbot login --claim --name demo-openbot",
	);
	assert.equal(login.stdin, "claim_signin_ok\n");
	const loginIndex = observed.indexOf(login);
	assert.equal(
		observed
			.slice(0, loginIndex)
			.filter((entry) => entry.command === OPENBOT_STATUS_COMMAND).length,
		5,
	);
	assert.equal(
		observed
			.slice(loginIndex + 1)
			.filter((entry) => entry.command === OPENBOT_STATUS_COMMAND).length,
		1,
	);
	for (const entry of observed) {
		if (entry !== login) {
			assert.equal(entry.stdin, undefined);
		}
		assert.equal(entry.command.includes("claim_signin_ok"), false);
	}
	const loginCall = fake.calls.find(
		(call) =>
			call.method === "exec" &&
			typeof call.args[1] === "string" &&
			(call.args[1] as string).includes("login --claim"),
	);
	assert.ok(loginCall);
	const meta = loginCall.args[2] as Record<string, unknown>;
	assert.equal(meta.stdinLength, "claim_signin_ok\n".length);
	assert.equal("stdin" in meta, false);
	assert.equal(methodNames(fake).includes("deleteMachine"), false);
	assert.equal(methodNames(fake).includes("forkMachine"), false);
	assert.equal(allOutput(ctx).join("\n").includes("claim_signin_ok"), false);
	assert.equal(JSON.stringify(fake.calls).includes("claim_signin_ok"), false);
	assert.match(allOutput(ctx).join("\n"), /<redacted>/);
	const outText = ctx.out.join("\n");
	assert.match(
		outText,
		/OpenBot on demo-openbot is signed in with the claim\./,
	);
	assert.match(outText, /server list as 'demo-openbot'/);
});

test("signin timeout sends no claim and points to signin with a new claim", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake, "demo-openbot");
	fake.onExec = (_id: string, command: string) =>
		command === OPENBOT_STATUS_COMMAND ? ok(LOADING_STATUS) : ok();
	const ctx = makeContext({ fake, env: { X: "claim_signin_timeout" } });

	const code = await withFastPolling(() =>
		runSignin(ctx, parsed("signin", "demo-openbot", "--claim-env", "X")),
	);
	assert.equal(code, 1);
	assert.equal(
		fake.calls.some(
			(call) =>
				call.method === "exec" &&
				typeof call.args[1] === "string" &&
				call.args[1].includes("login --claim"),
		),
		false,
	);
	assert.equal(methodNames(fake).includes("deleteMachine"), false);
	assert.equal(methodNames(fake).includes("forkMachine"), false);
	const errText = ctx.err.join("\n");
	assert.match(errText, /did not become ready for a claim/);
	assert.match(errText, /No claim was sent\./);
	assert.match(errText, /NEW claim/);
	assert.match(errText, /boxd-openbot signin demo-openbot --claim-file PATH/);
	assert.equal(
		allOutput(ctx).join("\n").includes("claim_signin_timeout"),
		false,
	);
});

test("signin dry-run makes no boxd calls and redacts the claim", async () => {
	const ctx = makeContext({ dryRun: true, env: { X: "claim_signin_dry" } });
	const code = await runSignin(
		ctx,
		parsed("signin", "demo-openbot", "--claim-env", "X", "--dry-run"),
	);
	assert.equal(code, 0);
	assert.equal(ctx.boxdCalls, 0);
	const outText = ctx.out.join("\n");
	assert.match(outText, /\[dry-run\] boxd machine get demo-openbot --json/);
	assert.match(
		outText,
		/boxd machine exec demo-openbot -- 'sudo openbot status'/,
	);
	assert.match(outText, /wait until OpenBot is ready for a claim/);
	assert.match(outText, /<redacted>/);
	assert.match(
		outText,
		/boxd machine exec demo-openbot -- 'sudo -u openbot -H openbot login --claim --name demo-openbot'/,
	);
	assert.equal(outText.includes("claim_signin_dry"), false);

	const noClaimCtx = makeContext({ dryRun: true });
	const noClaimCode = await runSignin(
		noClaimCtx,
		parsed("signin", "demo-openbot", "--dry-run"),
	);
	assert.equal(noClaimCode, 1);
	assert.equal(noClaimCtx.boxdCalls, 0);
	assert.match(noClaimCtx.err.join("\n"), /signin requires a claim/);
});

test("signin omits --name for an invalid server name and says how to rename", async () => {
	const fake = new FakeBoxd();
	const machine = await seedMachine(fake, "short");
	let loggedIn = false;
	fake.onExec = (_id: string, command: string): ExecOutput => {
		if (command.includes("login --claim")) {
			loggedIn = true;
			return ok("signed in\n");
		}
		if (command === OPENBOT_STATUS_COMMAND) {
			return ok(loggedIn ? SIGNED_IN_STATUS : READY_STATUS);
		}
		return ok();
	};
	const ctx = makeContext({ fake, env: { X: "claim_signin_short" } });
	const code = await withFastPolling(() =>
		runSignin(ctx, parsed("signin", "short", "--claim-env", "X")),
	);
	assert.equal(code, 0);
	assert.equal(machine.name, "short");
	const loginCall = fake.calls.find(
		(call) =>
			call.method === "exec" &&
			typeof call.args[1] === "string" &&
			(call.args[1] as string).includes("login --claim"),
	);
	assert.ok(loginCall);
	assert.equal(loginCall.args[0], machine.id);
	assert.equal(loginCall.args[1], "sudo -u openbot -H openbot login --claim");
	const outText = ctx.out.join("\n");
	assert.match(outText, /server list as 'OpenBot'/);
	assert.match(outText, /rename later with: sudo openbot name <name>/);
});

test("bake warns when signed in and saves the snapshot", async () => {
	const fake = new FakeBoxd();
	const machine = await seedMachine(fake);
	fake.onExec = (_id: string, command: string) =>
		command === OPENBOT_STATUS_COMMAND ? ok(SIGNED_IN_STATUS) : ok();
	const ctx = makeContext({ fake });

	const code = await runBake(
		ctx,
		parsed("bake", "demo-openbot", "template-one"),
	);
	assert.equal(code, 0);
	assert.deepEqual(methodNames(fake), ["getMachine", "exec", "createSnapshot"]);
	assert.equal(fake.calls[1]?.args[1], OPENBOT_STATUS_COMMAND);
	assert.deepEqual(fake.calls[2]?.args, [machine.id, "template-one"]);
	assert.deepEqual(fake.snapshots, [
		{ machineId: machine.id, name: "template-one" },
	]);
	const errText = ctx.err.join("\n");
	assert.match(
		errText,
		/a boxd snapshot captures this server's memory and disk/,
	);
	assert.match(errText, /demo-openbot is SIGNED IN to an OpenBot account/);
	assert.match(errText, /will copy that identity/);
	const outText = ctx.out.join("\n");
	assert.match(
		outText,
		/Snapshot template-one saved\. Create a server from it with:/,
	);
	assert.match(
		outText,
		/boxd-openbot create <name> --from-snapshot template-one/,
	);
});

test("bake reports a not-signed-in server as a good template", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake);
	fake.onExec = () => ok(SIGNED_OUT_STATUS);
	const ctx = makeContext({ fake });

	const code = await runBake(
		ctx,
		parsed("bake", "demo-openbot", "template-two"),
	);
	assert.equal(code, 0);
	assert.match(
		ctx.out.join("\n"),
		/demo-openbot is not signed in to an OpenBot account: a good state for a reusable template\./,
	);
	assert.equal(ctx.err.join("\n").includes("SIGNED IN"), false);
});

test("bake fails without saving when openbot status fails", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake);
	fake.onExec = () => ({ stdout: "", stderr: "no such unit\n", exitCode: 1 });
	const ctx = makeContext({ fake });

	const code = await runBake(
		ctx,
		parsed("bake", "demo-openbot", "template-one"),
	);
	assert.equal(code, 1);
	assert.equal(methodNames(fake).includes("createSnapshot"), false);
	assert.match(
		ctx.err.join("\n"),
		/could not read 'openbot status' on demo-openbot/,
	);
});

test("bake dry-run prints the plan without calling boxd", async () => {
	const ctx = makeContext({ dryRun: true });
	const code = await runBake(
		ctx,
		parsed("bake", "demo-openbot", "template-one"),
	);
	assert.equal(code, 0);
	assert.equal(ctx.boxdCalls, 0);
	const outText = ctx.out.join("\n");
	assert.match(
		outText,
		/\[dry-run\] boxd machine exec demo-openbot -- 'sudo openbot status'/,
	);
	assert.match(
		outText,
		/\[dry-run\] boxd snapshots save demo-openbot template-one --json/,
	);
});

test("status shows machine fields and the raw openbot status", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake);
	fake.onExec = () => ok(SIGNED_IN_STATUS);
	const ctx = makeContext({ fake });

	const code = await runStatus(ctx, parsed("status", "demo-openbot"));
	assert.equal(code, 0);
	assert.deepEqual(methodNames(fake), ["getMachine", "exec"]);
	assert.equal(fake.calls[1]?.args[1], OPENBOT_STATUS_COMMAND);
	const outText = ctx.out.join("\n");
	assert.match(outText, /Machine: {2}demo-openbot/);
	assert.match(outText, /Status: {3}running/);
	assert.match(outText, /Size: {5}2x8/);
	assert.match(outText, /URL: {6}https:\/\/demo-openbot\.boxd\.sh/);
	assert.match(outText, /SSH: {6}demo-openbot\.boxd/);
	assert.match(outText, /--- sudo openbot status ---/);
	assert.match(outText, /OpenBot 0\.89\.0/);
	assert.match(outText, /Account: user@example\.com/);
	assert.match(outText, /Server: boxd-kind-foam \(online\)/);
});

test("status --json prints one JSON object with the parsed status", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake);
	fake.onExec = () => ok(SIGNED_IN_STATUS);
	const ctx = makeContext({ fake });

	const code = await runStatus(ctx, parsed("status", "demo-openbot", "--json"));
	assert.equal(code, 0);
	assert.equal(ctx.out.length, 1);
	const parsedJson = JSON.parse(ctx.out[0] ?? "{}") as Record<string, unknown>;
	assert.equal(parsedJson.name, "demo-openbot");
	assert.equal(parsedJson.status, "running");
	assert.equal(parsedJson.size, "2x8");
	assert.equal(parsedJson.url, "https://demo-openbot.boxd.sh");
	assert.equal(parsedJson.sshAlias, "demo-openbot.boxd");
	assert.deepEqual(parsedJson.openbot, {
		version: "0.89.0",
		account: "user@example.com",
		server: "boxd-kind-foam (online)",
		signedIn: true,
	});
});

test("status dry-run and failure paths", async () => {
	const dryCtx = makeContext({ dryRun: true });
	assert.equal(await runStatus(dryCtx, parsed("status", "demo-openbot")), 0);
	assert.equal(dryCtx.boxdCalls, 0);
	assert.deepEqual(dryCtx.out, [
		"[dry-run] boxd machine get demo-openbot --json",
		"[dry-run] boxd machine exec demo-openbot -- 'sudo openbot status'",
	]);

	const fake = new FakeBoxd();
	await seedMachine(fake);
	fake.onExec = () => ({ stdout: "", stderr: "", exitCode: 1 });
	const ctx = makeContext({ fake });
	assert.equal(await runStatus(ctx, parsed("status", "demo-openbot")), 1);
	assert.match(
		ctx.err.join("\n"),
		/'sudo openbot status' failed on demo-openbot/,
	);
});

test("list prints an aligned table of app=openbot machines", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake, "alpha-openbot", { size: "2x8" });
	const beta = await seedMachine(fake, "beta-openbot", { size: "4x16" });
	beta.deleteAt = new Date("2027-01-01T00:00:00.000Z");
	await seedMachine(fake, "other-thing", { labels: { app: "other" } });
	fake.calls.length = 0;
	const ctx = makeContext({ fake });

	const code = await runList(ctx, parsed("list"));
	assert.equal(code, 0);
	assert.deepEqual(methodNames(fake), ["listMachines"]);
	assert.deepEqual(fake.calls[0]?.args, [{ app: "openbot" }]);
	assert.match(ctx.out[0] ?? "", /^NAME\s+STATUS\s+SIZE\s+URL\s+DELETE-AFTER$/);
	const table = ctx.out.join("\n");
	assert.match(
		table,
		/alpha-openbot\s+running\s+2x8\s+https:\/\/alpha-openbot\.boxd\.sh\s+-/,
	);
	assert.match(
		table,
		/beta-openbot\s+running\s+4x16\s+https:\/\/beta-openbot\.boxd\.sh\s+2027-01-01T00:00:00\.000Z/,
	);
	assert.equal(table.includes("other-thing"), false);

	const fakeEmpty = new FakeBoxd();
	const emptyCtx = makeContext({ fake: fakeEmpty });
	assert.equal(await runList(emptyCtx, parsed("list")), 0);
	assert.deepEqual(emptyCtx.out, ["No machines labeled app=openbot."]);
});

test("list --json prints the filtered machines", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake, "alpha-openbot", { size: "2x8" });
	await seedMachine(fake, "beta-openbot", { size: "8x32" });
	await seedMachine(fake, "other-thing", { labels: { app: "other" } });
	fake.calls.length = 0;
	const ctx = makeContext({ fake });

	const code = await runList(ctx, parsed("list", "--json"));
	assert.equal(code, 0);
	assert.equal(ctx.out.length, 1);
	const rows = JSON.parse(ctx.out[0] ?? "[]") as Array<Record<string, unknown>>;
	assert.equal(rows.length, 2);
	assert.equal(rows[0]?.name, "alpha-openbot");
	assert.equal(rows[0]?.size, "2x8");
	assert.equal(rows[1]?.name, "beta-openbot");
	assert.equal(rows[1]?.size, "8x32");
});

test("list dry-run never calls boxd", async () => {
	const ctx = makeContext({ dryRun: true });
	assert.equal(await runList(ctx, parsed("list")), 0);
	assert.equal(ctx.boxdCalls, 0);
	assert.deepEqual(ctx.out, [
		"[dry-run] boxd machine list --label app=openbot --json",
	]);
});

test("logs runs journalctl for openbot.service with -n and defaults to 100", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake);
	fake.onExec = () => ok("line one\nline two\n");
	const ctx = makeContext({ fake });

	const code = await runLogs(ctx, parsed("logs", "demo-openbot", "-n", "5"));
	assert.equal(code, 0);
	assert.deepEqual(methodNames(fake), ["getMachine", "exec"]);
	assert.equal(
		fake.calls[1]?.args[1],
		"sudo journalctl -u openbot.service -n 5 --no-pager",
	);
	assert.match(ctx.out.join("\n"), /line one/);
	assert.match(ctx.out.join("\n"), /line two/);

	fake.calls.length = 0;
	const defaultCtx = makeContext({ fake });
	assert.equal(await runLogs(defaultCtx, parsed("logs", "demo-openbot")), 0);
	assert.equal(
		fake.calls[1]?.args[1],
		"sudo journalctl -u openbot.service -n 100 --no-pager",
	);

	const shortCtx = makeContext({ fake });
	assert.equal(
		await runLogs(shortCtx, parsed("logs", "demo-openbot", "-n50")),
		0,
	);
	assert.equal(
		fake.calls[fake.calls.length - 1]?.args[1],
		"sudo journalctl -u openbot.service -n 50 --no-pager",
	);
});

test("logs validates -n and supports dry-run", async () => {
	const dryCtx = makeContext({ dryRun: true });
	assert.equal(await runLogs(dryCtx, parsed("logs", "demo-openbot")), 0);
	assert.equal(dryCtx.boxdCalls, 0);
	assert.deepEqual(dryCtx.out, [
		"[dry-run] boxd machine exec demo-openbot -- 'sudo journalctl -u openbot.service -n 100 --no-pager'",
	]);

	const badCtx = makeContext({ dryRun: true });
	assert.equal(
		await runLogs(badCtx, parsed("logs", "demo-openbot", "-n", "abc")),
		2,
	);
	assert.match(badCtx.err.join("\n"), /-n needs a positive integer, got 'abc'/);

	const zeroCtx = makeContext({ dryRun: true });
	assert.equal(
		await runLogs(zeroCtx, parsed("logs", "demo-openbot", "-n", "0")),
		2,
	);
	assert.match(zeroCtx.err.join("\n"), /-n must be between 1 and 100000/);
});

test("logs returns 1 when journalctl exits non-zero", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake);
	fake.onExec = () => ({ stdout: "", stderr: "no logs\n", exitCode: 1 });
	const ctx = makeContext({ fake });
	assert.equal(await runLogs(ctx, parsed("logs", "demo-openbot")), 1);
	assert.match(ctx.err.join("\n"), /no logs/);
});

test("destroy refuses without -y when not interactive", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake);
	const ctx = makeContext({ fake, interactive: false });

	const code = await runDestroy(ctx, parsed("destroy", "demo-openbot"));
	assert.equal(code, 1);
	assert.equal(ctx.boxdCalls, 0);
	assert.deepEqual(ctx.confirmCalls, []);
	assert.equal(fake.machines.size, 1);
	assert.match(
		ctx.err.join("\n"),
		/refusing to destroy demo-openbot without -y \(stdin is not a terminal\)/,
	);
});

test("destroy asks for confirmation when interactive and honors no", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake);
	const ctx = makeContext({
		fake,
		interactive: true,
		confirmResult: false,
	});

	const code = await runDestroy(ctx, parsed("destroy", "demo-openbot"));
	assert.equal(code, 0);
	assert.equal(ctx.boxdCalls, 0);
	assert.equal(ctx.confirmCalls.length, 1);
	assert.match(
		ctx.confirmCalls[0] ?? "",
		/Destroy machine demo-openbot and everything on it\? This cannot be undone\./,
	);
	assert.deepEqual(ctx.out, ["Aborted."]);
	assert.equal(fake.machines.size, 1);
});

test("destroy deletes the machine when confirmed or with -y", async () => {
	const fake = new FakeBoxd();
	const machine = await seedMachine(fake);
	const confirmCtx = makeContext({
		fake,
		interactive: true,
		confirmResult: true,
	});
	assert.equal(
		await runDestroy(confirmCtx, parsed("destroy", "demo-openbot")),
		0,
	);
	assert.deepEqual(methodNames(fake), ["getMachine", "deleteMachine"]);
	assert.deepEqual(fake.calls[1]?.args, [machine.id]);
	assert.equal(fake.machines.size, 0);
	assert.match(confirmCtx.out.join("\n"), /==> Destroying demo-openbot/);
	assert.match(confirmCtx.out.join("\n"), /Machine demo-openbot destroyed\./);

	const fake2 = new FakeBoxd();
	const machine2 = await seedMachine(fake2);
	const yesCtx = makeContext({ fake: fake2, interactive: false });
	assert.equal(
		await runDestroy(yesCtx, parsed("destroy", "demo-openbot", "-y")),
		0,
	);
	assert.deepEqual(methodNames(fake2), ["getMachine", "deleteMachine"]);
	assert.deepEqual(fake2.calls[1]?.args, [machine2.id]);
	assert.deepEqual(yesCtx.confirmCalls, []);
});

test("destroy dry-run never calls boxd or prompts", async () => {
	const ctx = makeContext({ dryRun: true });
	assert.equal(await runDestroy(ctx, parsed("destroy", "demo-openbot")), 0);
	assert.equal(ctx.boxdCalls, 0);
	assert.deepEqual(ctx.confirmCalls, []);
	assert.deepEqual(ctx.out, [
		"[dry-run] boxd machine remove demo-openbot -y --json",
	]);
});

test("args parser handles globals, aliases, help and errors", () => {
	const dry = parseArgs([
		"--dry-run",
		"create",
		"demo-openbot",
		"--size",
		"4x16",
	]);
	assert.equal(dry.kind, "run");
	if (dry.kind === "run") {
		assert.equal(dry.command.name, "create");
		assert.deepEqual(dry.args.positionals, ["demo-openbot"]);
		assert.equal(dry.args.flags["dry-run"], true);
		assert.equal(dry.args.flags.size, "4x16");
	}

	const help = parseArgs(["create", "--help"]);
	assert.equal(help.kind, "help");
	if (help.kind === "help") {
		assert.match(help.text, /^Usage: boxd-openbot create NAME/);
	}

	const forkHelp = parseArgs(["fork", "--help"]);
	assert.equal(forkHelp.kind, "help");
	if (forkHelp.kind === "help") {
		assert.match(
			forkHelp.text,
			/^Usage: boxd-openbot fork SRC NEW \[--delete-after DUR\]/,
		);
		assert.match(
			forkHelp.text,
			/\[--claim-file PATH \| --claim-env VAR\] \[--reidentify\] \[--force\] \[--dry-run\]/,
		);
		assert.match(forkHelp.text, /--reidentify/);
		assert.match(forkHelp.text, /--claim-file PATH/);
		assert.match(forkHelp.text, /--claim-env VAR/);
		assert.match(forkHelp.text, /--force/);
	}

	const signinHelp = parseArgs(["signin", "--help"]);
	assert.equal(signinHelp.kind, "help");
	if (signinHelp.kind === "help") {
		assert.match(
			signinHelp.text,
			/^Usage: boxd-openbot signin NAME \[--claim-file PATH \| --claim-env VAR\] \[--dry-run\]/,
		);
		assert.match(signinHelp.text, /--claim-file PATH/);
		assert.match(signinHelp.text, /--claim-env VAR/);
	}

	const enableCloneHelp = parseArgs(["enable-clone", "--help"]);
	assert.equal(enableCloneHelp.kind, "help");
	if (enableCloneHelp.kind === "help") {
		assert.match(
			enableCloneHelp.text,
			/^Usage: boxd-openbot enable-clone NAME \[--version REF\] \[--dry-run\]/,
		);
		assert.match(enableCloneHelp.text, /default: main/);
		assert.match(enableCloneHelp.text, /a commit SHA or tag/);
		assert.match(enableCloneHelp.text, /OPENBOT_BOXD_API_KEY/);
		assert.match(enableCloneHelp.text, /NODE_EXTRA_CA_CERTS/);
	}

	const doctorHelp = parseArgs(["doctor", "--help"]);
	assert.equal(doctorHelp.kind, "help");
	if (doctorHelp.kind === "help") {
		assert.match(
			doctorHelp.text,
			/^Usage: boxd-openbot doctor \[NAME\] \[--json\]/,
		);
		assert.match(doctorHelp.text, /machine limit/);
		assert.match(doctorHelp.text, /may hit the org limit/);
		assert.match(doctorHelp.text, /checks:\[\{name,ok,detail,fix\}\]/);
	}

	const createHelp = parseArgs(["create", "--help"]);
	assert.equal(createHelp.kind, "help");
	if (createHelp.kind === "help") {
		assert.match(createHelp.text, /--with-clone/);
	}

	const mainHelp = parseArgs(["--help"]);
	assert.equal(mainHelp.kind, "help");
	if (mainHelp.kind === "help") {
		assert.match(mainHelp.text, /fork SRC NEW/);
		assert.match(mainHelp.text, /fork options:/);
		assert.match(mainHelp.text, /signin NAME/);
		assert.match(mainHelp.text, /signin options:/);
		assert.match(mainHelp.text, /enable-clone NAME/);
		assert.match(mainHelp.text, /doctor \[NAME\]/);
		assert.match(mainHelp.text, /--with-clone/);
		assert.match(mainHelp.text, /--version REF/);
		assert.match(mainHelp.text, /--force/);
	}

	const version = parseArgs(["--version"]);
	assert.equal(version.kind, "version");

	const alias = parseArgs(["ls", "--json"]);
	assert.equal(alias.kind, "run");
	if (alias.kind === "run") {
		assert.equal(alias.command.name, "list");
		assert.equal(alias.args.flags.json, true);
	}

	const attached = parseArgs(["logs", "demo-openbot", "-n50"]);
	assert.equal(attached.kind, "run");
	if (attached.kind === "run") {
		assert.equal(attached.args.flags.n, "50");
	}

	const equals = parseArgs(["fork", "srv-a1", "srv-b2", "--delete-after=2h"]);
	assert.equal(equals.kind, "run");
	if (equals.kind === "run") {
		assert.equal(equals.args.flags["delete-after"], "2h");
	}

	const forkFlags = parseArgs([
		"fork",
		"srv-a1",
		"srv-b2",
		"--claim-file",
		"claim.txt",
		"--force",
	]);
	assert.equal(forkFlags.kind, "run");
	if (forkFlags.kind === "run") {
		assert.equal(forkFlags.args.flags["claim-file"], "claim.txt");
		assert.equal(forkFlags.args.flags.force, true);
	}

	const enableClone = parseArgs([
		"enable-clone",
		"kind-foam",
		"--version",
		"v0.2.0",
	]);
	assert.equal(enableClone.kind, "run");
	if (enableClone.kind === "run") {
		assert.equal(enableClone.args.flags.version, "v0.2.0");
	}

	const withClone = parseArgs(["create", "demo-openbot", "--with-clone"]);
	assert.equal(withClone.kind, "run");
	if (withClone.kind === "run") {
		assert.equal(withClone.args.flags["with-clone"], true);
	}

	const doctor = parseArgs(["doctor"]);
	assert.equal(doctor.kind, "run");
	if (doctor.kind === "run") {
		assert.deepEqual(doctor.args.positionals, []);
	}

	const unknownFlag = parseArgs(["create", "demo-openbot", "--bogus"]);
	assert.equal(unknownFlag.kind, "error");
	if (unknownFlag.kind === "error") {
		assert.equal(unknownFlag.exitCode, 2);
		assert.match(unknownFlag.message, /unknown option for create: --bogus/);
		assert.match(unknownFlag.usage, /^Usage: boxd-openbot create/);
	}

	const missing = parseArgs(["create"]);
	assert.equal(missing.kind, "error");
	if (missing.kind === "error") {
		assert.equal(missing.exitCode, 2);
	}

	const unknownCommand = parseArgs(["nope"]);
	assert.equal(unknownCommand.kind, "error");
	if (unknownCommand.kind === "error") {
		assert.equal(unknownCommand.exitCode, 2);
	}

	const missingValue = parseArgs(["create", "demo-openbot", "--size"]);
	assert.equal(missingValue.kind, "error");
	if (missingValue.kind === "error") {
		assert.equal(missingValue.exitCode, 2);
		assert.match(missingValue.message, /--size needs a value/);
	}
});

test("claim command flags are not accepted as argv values", () => {
	const result = parseArgs(["create", "demo-openbot", "--claim", "secret123"]);
	assert.equal(result.kind, "error");
	if (result.kind === "error") {
		assert.equal(result.exitCode, 2);
		assert.match(result.message, /unknown option for create: --claim/);
	}

	const fake = new FakeBoxd();
	installExecHandler(fake);
	const ctx = makeContext({ fake });
	const args = parsed("create", "demo-openbot");
	assert.equal(args.flags["claim-env"], undefined);
	assert.equal(allOutput(ctx).includes("secret123"), false);
});
