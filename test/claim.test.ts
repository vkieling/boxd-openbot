import assert from "node:assert/strict";
import { test } from "node:test";
import { run as runCreate } from "../src/commands/create.ts";
import { run as runFork } from "../src/commands/fork.ts";
import { run as runSignin } from "../src/commands/signin.ts";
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

const SECRET = "CLAIM_SUPER_SECRET_123";
const STATUS_SIGNED_IN = `OpenBot 0.89.0
Account: user@example.com
Server: boxd-kind-foam (online)
`;
const STATUS_SIGNED_OUT = `OpenBot 0.89.0
Account: signed out. Sign in with: openbot login
Server: boxd-kind-foam (online)
`;
const STATUS_READY = `OpenBot 0.89.0
Account: signed out. Sign in with: openbot login
Server: unconfigured
`;
const STATUS_LOADING = `OpenBot 0.89.0
Account: loading
Server: loading
`;
const STATUS_ERROR = `OpenBot 0.89.0
Account: signed out. Sign in with: openbot login
Server: boxd-kind-foam (error)
`;

async function seedMachine(fake: FakeBoxd, name: string): Promise<MachineInfo> {
	const created = await fake.createMachine({
		name,
		size: "1x4",
		labels: { ...LABELS },
	});
	const stored = fake.machines.get(created.id);
	assert.ok(stored);
	stored.status = "running";
	fake.calls.length = 0;
	return stored;
}

function ok(stdout = ""): ExecOutput {
	return { stdout, stderr: "", exitCode: 0 };
}

function assertNoSecret(lines: string[]): void {
	for (const line of lines) {
		assert.equal(
			line.includes(SECRET),
			false,
			`secret leaked in output line: ${line}`,
		);
	}
}

function installCall(fake: FakeBoxd) {
	const call = fake.calls.find(
		(candidate) =>
			candidate.method === "exec" &&
			typeof candidate.args[1] === "string" &&
			(candidate.args[1] as string).includes("install-server.sh"),
	);
	assert.ok(call, "expected an install exec call");
	return call;
}

function assertClaimOnStdinOnly(
	fake: FakeBoxd,
	observed: Array<{ command: string; stdin?: string }>,
): void {
	assertNoSecret(fake.calls.map((call) => JSON.stringify(call.args)));
	for (const call of observeExecCalls(observed)) {
		assert.equal(call.command.includes(SECRET), false);
	}
	const install = observed.find((entry) =>
		entry.command.includes("install-server.sh"),
	);
	assert.ok(install, "expected install exec to run");
	assert.equal(install.stdin, `OPENBOT_CLAIM=${SECRET}\n`);
	assert.match(install.command, /head -n1/);
	assert.match(install.command, /curl -fsSL .*install-server\.sh/);
	assert.match(install.command, /sudo bash -s -- --name demo-openbot/);
	assert.equal(install.command.includes(SECRET), false);

	const call = installCall(fake);
	const meta = call.args[2] as Record<string, unknown>;
	assert.equal(meta.stdinLength, `OPENBOT_CLAIM=${SECRET}\n`.length);
	assert.equal("stdin" in meta, false);

	for (const entry of observed) {
		if (entry.command === PROBE_OPENBOT_COMMAND) {
			assert.equal(entry.stdin, undefined);
		}
		if (entry.command === OPENBOT_STATUS_COMMAND) {
			assert.equal(entry.stdin, undefined);
		}
	}
}

function observeExecCalls(
	observed: Array<{ command: string; stdin?: string }>,
): Array<{ command: string; stdin?: string }> {
	return observed;
}

test("claim from --claim-env travels only on install stdin", async () => {
	const fake = new FakeBoxd();
	const observed: Array<{ command: string; stdin?: string }> = [];
	fake.onExec = (id: string, command: string, stdin?: string): ExecOutput => {
		observed.push({ command, stdin });
		if (command === PROBE_OPENBOT_COMMAND) {
			return ok("no\n");
		}
		if (command === OPENBOT_STATUS_COMMAND) {
			return ok(STATUS_SIGNED_IN);
		}
		return ok(`${id} installed\n`);
	};
	const ctx = makeContext({ fake, env: { OPENBOT_CLAIM: SECRET } });

	const code = await runCreate(
		ctx,
		parsed("create", "demo-openbot", "--claim-env", "OPENBOT_CLAIM"),
	);
	assert.equal(code, 0);
	assertNoSecret(allOutput(ctx));
	assertClaimOnStdinOnly(fake, observed);
});

test("claim from --claim-file travels only on install stdin", async () => {
	const fake = new FakeBoxd();
	const observed: Array<{ command: string; stdin?: string }> = [];
	fake.onExec = (_id: string, command: string, stdin?: string): ExecOutput => {
		observed.push({ command, stdin });
		if (command === PROBE_OPENBOT_COMMAND) {
			return ok("no\n");
		}
		if (command === OPENBOT_STATUS_COMMAND) {
			return ok(STATUS_SIGNED_IN);
		}
		return ok("installed\n");
	};
	const ctx = makeContext({
		fake,
		files: { "claim.txt": `  ${SECRET}  \nsecond line\n` },
	});

	const code = await runCreate(
		ctx,
		parsed("create", "demo-openbot", "--claim-file", "claim.txt"),
	);
	assert.equal(code, 0);
	assertNoSecret(allOutput(ctx));
	assertClaimOnStdinOnly(fake, observed);
});

test("dry-run with a claim env redacts the value and never calls boxd", async () => {
	const ctx = makeContext({ dryRun: true, env: { X: SECRET } });
	const code = await runCreate(
		ctx,
		parsed("create", "demo-openbot", "--claim-env", "X", "--dry-run"),
	);
	assert.equal(code, 0);
	assert.equal(ctx.boxdCalls, 0);
	assertNoSecret(allOutput(ctx));
	const outText = ctx.out.join("\n");
	assert.match(outText, /OPENBOT_CLAIM=<redacted>/);
	assert.match(outText, /\[dry-run\]/);
	assert.match(outText, /head -n1/);
	assert.match(outText, /--name demo-openbot/);
});

test("dry-run with a claim file redacts the value and never calls boxd", async () => {
	const ctx = makeContext({
		dryRun: true,
		files: { "claim.txt": `${SECRET}\n` },
	});
	const code = await runCreate(
		ctx,
		parsed("create", "demo-openbot", "--claim-file", "claim.txt", "--dry-run"),
	);
	assert.equal(code, 0);
	assert.equal(ctx.boxdCalls, 0);
	assertNoSecret(allOutput(ctx));
	assert.match(ctx.out.join("\n"), /OPENBOT_CLAIM=<redacted>/);
});

test("dry-run with a missing claim file fails without calling boxd", async () => {
	const ctx = makeContext({ dryRun: true, files: {} });
	const code = await runCreate(
		ctx,
		parsed(
			"create",
			"demo-openbot",
			"--claim-file",
			"missing.txt",
			"--dry-run",
		),
	);
	assert.equal(code, 1);
	assert.equal(ctx.boxdCalls, 0);
	assert.match(ctx.err.join("\n"), /claim file does not exist: missing\.txt/);
});

test("an invalid claim value is rejected without being echoed", async () => {
	const invalid = "secret123;touch /tmp/x";
	const ctx = makeContext({
		fake: new FakeBoxd(),
		env: { OPENBOT_CLAIM: invalid },
	});
	const code = await runCreate(
		ctx,
		parsed("create", "demo-openbot", "--claim-env", "OPENBOT_CLAIM"),
	);
	assert.equal(code, 1);
	assert.equal(ctx.boxdCalls, 0);
	assert.equal(allOutput(ctx).join("\n").includes("secret123"), false);
	assert.match(
		ctx.err.join("\n"),
		/does not contain a single valid claim token/,
	);
});

test("claim is redacted from installer output and API error messages", async () => {
	const fake = new FakeBoxd();
	fake.onExec = (_id: string, command: string, stdin?: string): ExecOutput => {
		if (command === PROBE_OPENBOT_COMMAND) {
			return ok("no\n");
		}
		if (command === OPENBOT_STATUS_COMMAND) {
			return ok(STATUS_SIGNED_IN);
		}
		return {
			stdout: `saw ${stdin ?? ""}`,
			stderr: `remote note ${stdin ?? ""}`,
			exitCode: 0,
		};
	};
	const ctx = makeContext({ fake, env: { OPENBOT_CLAIM: SECRET } });
	const code = await runCreate(
		ctx,
		parsed("create", "demo-openbot", "--claim-env", "OPENBOT_CLAIM"),
	);
	assert.equal(code, 0);
	assertNoSecret(allOutput(ctx));
	assert.match(ctx.out.join("\n"), /<redacted>/);

	const failing = new FakeBoxd();
	failing.failNext("createMachine", new Error(`upstream said ${SECRET}`));
	const failCtx = makeContext({
		fake: failing,
		env: { OPENBOT_CLAIM: SECRET },
	});
	const failCode = await runCreate(
		failCtx,
		parsed("create", "demo-openbot", "--claim-env", "OPENBOT_CLAIM"),
	);
	assert.equal(failCode, 1);
	assertNoSecret(allOutput(failCtx));
	assert.match(failCtx.err.join("\n"), /<redacted>/);
});

test("claim on a snapshot server still goes only to stdin", async () => {
	const fake = new FakeBoxd();
	const observed: Array<{ command: string; stdin?: string }> = [];
	fake.onExec = (_id: string, command: string, stdin?: string): ExecOutput => {
		observed.push({ command, stdin });
		if (command === PROBE_OPENBOT_COMMAND) {
			return ok("yes\n");
		}
		if (command === OPENBOT_STATUS_COMMAND) {
			return ok(STATUS_SIGNED_IN);
		}
		return ok("upgraded\n");
	};
	const ctx = makeContext({ fake, env: { OPENBOT_CLAIM: SECRET } });
	const code = await runCreate(
		ctx,
		parsed(
			"create",
			"demo-openbot",
			"--from-snapshot",
			"template-one",
			"--claim-env",
			"OPENBOT_CLAIM",
		),
	);
	assert.equal(code, 0);
	assertNoSecret(allOutput(ctx));
	assertClaimOnStdinOnly(fake, observed);
});

test("fork with --claim-env sends the claim only on the fork's login stdin", async () => {
	const fake = new FakeBoxd();
	const source = await seedMachine(fake, "source-one");
	const observed: Array<{ id: string; command: string; stdin?: string }> = [];
	fake.onExec = (id: string, command: string, stdin?: string): ExecOutput => {
		observed.push({ id, command, stdin });
		if (command === OPENBOT_STATUS_COMMAND) {
			return ok(id === source.id ? STATUS_SIGNED_OUT : STATUS_SIGNED_IN);
		}
		return ok("signed in\n");
	};
	const ctx = makeContext({ fake, env: { X: SECRET } });

	const code = await runFork(
		ctx,
		parsed("fork", "source-one", "new-one", "--claim-env", "X"),
	);
	assert.equal(code, 0);
	const fork = [...fake.machines.values()].find(
		(machine) => machine.name === "new-one",
	);
	assert.ok(fork);
	assert.notEqual(fork.id, source.id);
	assert.deepEqual(methodNames(fake), [
		"getMachine",
		"exec",
		"forkMachine",
		"exec",
		"exec",
	]);
	assert.deepEqual(fake.calls[1]?.args, [
		source.id,
		OPENBOT_STATUS_COMMAND,
		{},
	]);
	const loginCall = fake.calls[3];
	const verifyCall = fake.calls[4];
	assert.equal(loginCall?.args[0], fork.id);
	assert.notEqual(loginCall?.args[0], source.id);
	assert.equal(
		loginCall?.args[1],
		"sudo -u openbot -H openbot login --claim --name new-one",
	);
	const meta = loginCall?.args[2] as Record<string, unknown>;
	assert.equal(meta.stdinLength, `${SECRET}\n`.length);
	assert.equal("stdin" in meta, false);
	assert.equal(verifyCall?.args[0], fork.id);
	assert.equal(verifyCall?.args[1], OPENBOT_STATUS_COMMAND);
	const verifyMeta = verifyCall?.args[2] as Record<string, unknown> | undefined;
	assert.equal(verifyMeta?.stdinLength, undefined);
	assertNoSecret(fake.calls.map((call) => JSON.stringify(call.args)));
	assertNoSecret(allOutput(ctx));

	const loginObserved = observed.find((entry) =>
		entry.command.includes("login --claim"),
	);
	assert.ok(loginObserved);
	assert.equal(loginObserved.id, fork.id);
	assert.notEqual(loginObserved.id, source.id);
	assert.equal(loginObserved.stdin, `${SECRET}\n`);
	for (const entry of observed) {
		assert.equal(entry.command.includes(SECRET), false);
		if (entry !== loginObserved) {
			assert.equal(entry.stdin, undefined);
		}
	}
	const outText = ctx.out.join("\n");
	assert.match(outText, /OpenBot is signed in on new-one with the claim\./);
	assert.match(outText, /server list as 'new-one'/);
	assert.match(outText, /ssh new-one\.boxd/);
});

test("fork with --claim-file sends the trimmed claim only on the fork's login stdin", async () => {
	const fake = new FakeBoxd();
	const source = await seedMachine(fake, "source-one");
	const observed: Array<{ id: string; command: string; stdin?: string }> = [];
	fake.onExec = (id: string, command: string, stdin?: string): ExecOutput => {
		observed.push({ id, command, stdin });
		if (command === OPENBOT_STATUS_COMMAND) {
			return ok(id === source.id ? STATUS_SIGNED_OUT : STATUS_SIGNED_IN);
		}
		return ok("signed in\n");
	};
	const ctx = makeContext({
		fake,
		files: { "claim.txt": `  ${SECRET}  \nsecond line\n` },
	});

	const code = await runFork(
		ctx,
		parsed("fork", "source-one", "new-one", "--claim-file", "claim.txt"),
	);
	assert.equal(code, 0);
	const login = observed.find((entry) =>
		entry.command.includes("login --claim"),
	);
	assert.ok(login);
	assert.equal(login.stdin, `${SECRET}\n`);
	assertNoSecret(allOutput(ctx));
	const loginCall = fake.calls.find(
		(call) =>
			call.method === "exec" &&
			typeof call.args[1] === "string" &&
			(call.args[1] as string).includes("login --claim"),
	);
	assert.ok(loginCall);
	const meta = loginCall.args[2] as Record<string, unknown>;
	assert.equal(meta.stdinLength, `${SECRET}\n`.length);
	assert.equal("stdin" in meta, false);
});

test("fork claim login omits --name for an invalid server name and says how to rename", async () => {
	const fake = new FakeBoxd();
	const source = await seedMachine(fake, "source-one");
	const observed: Array<{ id: string; command: string; stdin?: string }> = [];
	fake.onExec = (id: string, command: string, stdin?: string): ExecOutput => {
		observed.push({ id, command, stdin });
		if (command === OPENBOT_STATUS_COMMAND) {
			return ok(id === source.id ? STATUS_SIGNED_OUT : STATUS_SIGNED_IN);
		}
		return ok("signed in\n");
	};
	const ctx = makeContext({ fake, env: { X: SECRET } });

	const code = await runFork(
		ctx,
		parsed("fork", "source-one", "short", "--claim-env", "X"),
	);
	assert.equal(code, 0);
	const login = observed.find((entry) =>
		entry.command.includes("login --claim"),
	);
	assert.ok(login);
	assert.equal(login.command, "sudo -u openbot -H openbot login --claim");
	assert.equal(login.command.includes("--name"), false);
	assert.equal(login.stdin, `${SECRET}\n`);
	const outText = ctx.out.join("\n");
	assert.match(outText, /not a 6-32 character OpenBot server name/);
	assert.match(outText, /rename later with: sudo openbot name <name>/);
	assert.match(outText, /server list as 'OpenBot'/);
	assertNoSecret(allOutput(ctx));
});

test("fork claim output is redacted when the remote command echoes it", async () => {
	const fake = new FakeBoxd();
	const source = await seedMachine(fake, "source-one");
	fake.onExec = (id: string, command: string, stdin?: string): ExecOutput => {
		if (command === OPENBOT_STATUS_COMMAND) {
			return ok(id === source.id ? STATUS_SIGNED_OUT : STATUS_SIGNED_IN);
		}
		return {
			stdout: `saw ${stdin ?? ""}`,
			stderr: `note ${stdin ?? ""}`,
			exitCode: 0,
		};
	};
	const ctx = makeContext({ fake, env: { X: SECRET } });
	const code = await runFork(
		ctx,
		parsed("fork", "source-one", "new-one", "--claim-env", "X"),
	);
	assert.equal(code, 0);
	assertNoSecret(allOutput(ctx));
	assert.match(ctx.out.join("\n"), /<redacted>/);
	assert.match(ctx.err.join("\n"), /<redacted>/);
});

test("fork refuses a signed-in source with a claim without sending or printing the claim", async () => {
	const fake = new FakeBoxd();
	const source = await seedMachine(fake, "source-one");
	fake.onExec = (_id: string, command: string) =>
		command === OPENBOT_STATUS_COMMAND ? ok(STATUS_SIGNED_IN) : ok();
	const ctx = makeContext({ fake, env: { X: SECRET } });

	const code = await runFork(
		ctx,
		parsed("fork", "source-one", "new-one", "--claim-env", "X"),
	);
	assert.equal(code, 1);
	assert.deepEqual(methodNames(fake), ["getMachine", "exec"]);
	assert.deepEqual(fake.calls[1]?.args, [
		source.id,
		OPENBOT_STATUS_COMMAND,
		{},
	]);
	assertNoSecret(allOutput(ctx));
	assertNoSecret(fake.calls.map((call) => JSON.stringify(call.args)));
});

test("fork --reidentify sends the claim only on stdin to the copy's id", async () => {
	const fake = new FakeBoxd();
	const source = await seedMachine(fake, "source-one");
	const observed: Array<{ id: string; command: string; stdin?: string }> = [];
	let copyPolls = 0;
	let loggedIn = false;
	fake.onExec = (id: string, command: string, stdin?: string): ExecOutput => {
		observed.push({ id, command, stdin });
		if (command.includes("OPENBOT_REIDENTIFY")) {
			return ok(STATUS_SIGNED_OUT);
		}
		if (command === RESTART_OPENBOT_COMMAND) {
			return ok();
		}
		if (command.includes("login --claim")) {
			loggedIn = true;
			return {
				stdout: `saw ${stdin ?? ""}`,
				stderr: `note ${stdin ?? ""}`,
				exitCode: 0,
			};
		}
		if (command === OPENBOT_STATUS_COMMAND) {
			if (id === source.id || loggedIn) {
				return ok(STATUS_SIGNED_IN);
			}
			copyPolls += 1;
			if (copyPolls === 1) {
				return ok(STATUS_LOADING);
			}
			if (copyPolls === 2) {
				return ok(STATUS_ERROR);
			}
			return ok(STATUS_READY);
		}
		return ok();
	};
	const ctx = makeContext({ fake, env: { X: SECRET } });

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
	assert.equal(copyPolls, 5);
	assert.equal(code, 0);
	const copy = [...fake.machines.values()].find(
		(machine) => machine.name === "new-one",
	);
	assert.ok(copy);
	assert.notEqual(copy.id, source.id);
	assertNoSecret(allOutput(ctx));
	assertNoSecret(fake.calls.map((call) => JSON.stringify(call.args)));
	assert.match(allOutput(ctx).join("\n"), /<redacted>/);

	const login = observed.find((entry) =>
		entry.command.includes("login --claim"),
	);
	assert.ok(login);
	assert.equal(login.id, copy.id);
	assert.notEqual(login.id, source.id);
	assert.equal(
		login.command,
		"sudo -u openbot -H openbot login --claim --name new-one",
	);
	assert.equal(login.stdin, `${SECRET}\n`);
	const loginCall = fake.calls.find(
		(call) =>
			call.method === "exec" &&
			typeof call.args[1] === "string" &&
			(call.args[1] as string).includes("login --claim"),
	);
	assert.ok(loginCall);
	assert.equal(loginCall.args[0], copy.id);
	const meta = loginCall.args[2] as Record<string, unknown>;
	assert.equal(meta.stdinLength, `${SECRET}\n`.length);
	assert.equal("stdin" in meta, false);

	const cleanup = observed.find((entry) =>
		entry.command.includes("OPENBOT_REIDENTIFY"),
	);
	assert.ok(cleanup);
	assert.equal(cleanup.id, copy.id);
	assert.equal(cleanup.stdin, undefined);
	assert.equal(cleanup.command.includes(SECRET), false);
	// The offline logout runs before the identity files are moved aside.
	assert.ok(
		cleanup.command.indexOf("openbot logout") <
			cleanup.command.indexOf("openbot-team-server-v2.json"),
	);

	const statusEntries = observed.filter(
		(entry) => entry.command === OPENBOT_STATUS_COMMAND,
	);
	assert.ok(statusEntries.some((entry) => entry.id === copy.id));
	assert.ok(statusEntries.some((entry) => entry.id === source.id));
	for (const entry of observed) {
		assert.equal(entry.command.includes(SECRET), false);
		if (entry !== login) {
			assert.equal(entry.stdin, undefined);
		}
	}
});

test("fork --reidentify dry-run with --claim-file redacts the value", async () => {
	const ctx = makeContext({
		dryRun: true,
		files: { "claim.txt": `${SECRET}\n` },
	});
	const code = await runFork(
		ctx,
		parsed(
			"fork",
			"a-openbot",
			"b-openbot",
			"--reidentify",
			"--claim-file",
			"claim.txt",
			"--dry-run",
		),
	);
	assert.equal(code, 0);
	assert.equal(ctx.boxdCalls, 0);
	assertNoSecret(allOutput(ctx));
	assert.match(ctx.out.join("\n"), /<redacted>/);
	assert.match(ctx.out.join("\n"), /login --claim --name b-openbot/);
});

test("signin with --claim-file sends the claim only on stdin and redacts output", async () => {
	const fake = new FakeBoxd();
	const machine = await seedMachine(fake, "demo-openbot");
	const observed: Array<{ id: string; command: string; stdin?: string }> = [];
	let readyPolls = 0;
	let loggedIn = false;
	fake.onExec = (id: string, command: string, stdin?: string): ExecOutput => {
		observed.push({ id, command, stdin });
		if (command.includes("login --claim")) {
			loggedIn = true;
			return {
				stdout: `saw ${stdin ?? ""}`,
				stderr: `note ${stdin ?? ""}`,
				exitCode: 0,
			};
		}
		if (command === OPENBOT_STATUS_COMMAND) {
			if (loggedIn) {
				return ok(STATUS_SIGNED_IN);
			}
			readyPolls += 1;
			return ok(readyPolls === 1 ? STATUS_LOADING : STATUS_READY);
		}
		return ok();
	};
	const ctx = makeContext({
		fake,
		files: { "claim.txt": `  ${SECRET}  \nsecond line\n` },
	});

	const code = await withFastPolling(() =>
		runSignin(
			ctx,
			parsed("signin", "demo-openbot", "--claim-file", "claim.txt"),
		),
	);
	assert.equal(code, 0);
	assertNoSecret(allOutput(ctx));
	assertNoSecret(fake.calls.map((call) => JSON.stringify(call.args)));
	assert.match(allOutput(ctx).join("\n"), /<redacted>/);
	const login = observed.find((entry) =>
		entry.command.includes("login --claim"),
	);
	assert.ok(login);
	assert.equal(login.id, machine.id);
	assert.equal(
		login.command,
		"sudo -u openbot -H openbot login --claim --name demo-openbot",
	);
	assert.equal(login.stdin, `${SECRET}\n`);
	const loginCall = fake.calls.find(
		(call) =>
			call.method === "exec" &&
			typeof call.args[1] === "string" &&
			(call.args[1] as string).includes("login --claim"),
	);
	assert.ok(loginCall);
	assert.equal(loginCall.args[0], machine.id);
	const meta = loginCall.args[2] as Record<string, unknown>;
	assert.equal(meta.stdinLength, `${SECRET}\n`.length);
	assert.equal("stdin" in meta, false);
	for (const entry of observed) {
		assert.equal(entry.command.includes(SECRET), false);
		if (entry !== login) {
			assert.equal(entry.stdin, undefined);
		}
	}
});
