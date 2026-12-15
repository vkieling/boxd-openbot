import assert from "node:assert/strict";
import { test } from "node:test";
import { run as runCreate } from "../src/commands/create.ts";
import {
	OPENBOT_STATUS_COMMAND,
	PROBE_OPENBOT_COMMAND,
} from "../src/openbot.ts";
import type { ExecOutput } from "../src/types.ts";
import { FakeBoxd } from "./fake.ts";
import { allOutput, makeContext, parsed } from "./helpers.ts";

const SECRET = "CLAIM_SUPER_SECRET_123";
const STATUS_SIGNED_IN = `OpenBot 0.89.0
Account: user@example.com
Server: boxd-kind-foam (online)
`;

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
