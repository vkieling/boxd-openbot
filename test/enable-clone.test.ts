import assert from "node:assert/strict";
import { test } from "node:test";
import { run as runCreate } from "../src/commands/create.ts";
import { run as runDoctor } from "../src/commands/doctor.ts";
import {
	CLONE_SECRET_NAME,
	cloneTarballUrl,
	DROPIN_PATH,
	EGRESS_CA_PATH,
	enableCloneFix,
	run as runEnableClone,
} from "../src/commands/enable-clone.ts";
import {
	OPENBOT_STATUS_COMMAND,
	PROBE_OPENBOT_COMMAND,
} from "../src/openbot.ts";
import type { ExecOutput, MachineInfo } from "../src/types.ts";
import { CLI_VERSION } from "../src/version.ts";
import { FakeBoxd } from "./fake.ts";
import {
	allOutput,
	makeContext,
	methodNames,
	parsed,
	type TestContext,
} from "./helpers.ts";

const PLACEHOLDER = "bxds_PLACEHOLDER_enable_123";
const DROPIN_CONTENT = `[Service]
Environment=${CLONE_SECRET_NAME}=${PLACEHOLDER}
Environment=NODE_EXTRA_CA_CERTS=${EGRESS_CA_PATH}`;

const SIGNED_OUT_STATUS = `OpenBot 0.89.0
Account: signed out. Sign in with: openbot login
Server: boxd-kind-foam (online)
`;

function ok(stdout = ""): ExecOutput {
	return { stdout, stderr: "", exitCode: 0 };
}

async function seedMachine(
	fake: FakeBoxd,
	name = "kind-foam",
): Promise<MachineInfo> {
	const created = await fake.createMachine({
		name,
		size: "2x8",
		labels: { app: "openbot" },
	});
	const stored = fake.machines.get(created.id);
	assert.ok(stored);
	stored.status = "running";
	fake.calls.length = 0;
	return stored;
}

function addSecret(fake: FakeBoxd): void {
	fake.secrets.push({
		name: CLONE_SECRET_NAME,
		scope: "private",
		domains: ["boxd.sh", "*.boxd.sh"],
	});
}

function execCommands(fake: FakeBoxd): string[] {
	return fake.calls
		.filter((call) => call.method === "exec")
		.map((call) => call.args[1] as string);
}

function assertNoPlaceholder(ctx: TestContext, fake?: FakeBoxd): void {
	for (const line of allOutput(ctx)) {
		assert.equal(line.includes(PLACEHOLDER), false, `leaked in: ${line}`);
	}
	if (fake) {
		assert.equal(JSON.stringify(fake.calls).includes(PLACEHOLDER), false);
	}
}

function cloneExecResponder(
	fake: FakeBoxd,
	options: {
		existingDropin?: string;
		placeholder?: string;
		installExit?: number;
	} = {},
): { written: string[] } {
	const written: string[] = [];
	const placeholder =
		options.placeholder === undefined ? PLACEHOLDER : options.placeholder;
	fake.onExec = (_id: string, command: string, stdin?: string) => {
		if (command.includes("npm install -g")) {
			return {
				stdout: "added 1 package\n",
				stderr: options.installExit ? "npm ERR!\n" : "",
				exitCode: options.installExit ?? 0,
			};
		}
		if (command.includes(`printf "%s" "\${OPENBOT_BOXD_API_KEY:-}"`)) {
			return ok(placeholder);
		}
		if (command.includes(`cat ${DROPIN_PATH}`)) {
			return ok(options.existingDropin ?? "");
		}
		if (command.includes(`cat > ${DROPIN_PATH}`)) {
			if (stdin !== undefined) {
				written.push(stdin);
			}
			return ok();
		}
		return ok();
	};
	return { written };
}

test("enable-clone installs CLI and skill and reads the placeholder", async () => {
	const fake = new FakeBoxd();
	const machine = await seedMachine(fake);
	addSecret(fake);
	cloneExecResponder(fake, { existingDropin: `${DROPIN_CONTENT}\n` });
	const ctx = makeContext({ fake, env: { X: "unused" } });

	const code = await runEnableClone(ctx, parsed("enable-clone", "kind-foam"));
	assert.equal(code, 0);
	assert.deepEqual(methodNames(fake), [
		"getMachine",
		"exec",
		"listSecrets",
		"exec",
		"exec",
	]);
	assert.equal(fake.calls[0]?.args[0], "kind-foam");
	const commands = execCommands(fake);
	const install = commands[0] ?? "";
	assert.match(install, /^sudo -u openbot -H bash -lc /);
	assert.match(install, /npm install -g --prefix ~\/\.local/);
	assert.ok(install.includes(cloneTarballUrl("main")));
	assert.ok(
		install.includes('pkg="$HOME/.local/lib/node_modules/boxd-openbot"'),
	);
	assert.ok(
		install.includes(
			'install -m 644 "$pkg/skills/openbot-clone/SKILL.md" "$HOME/.claude/skills/openbot-clone/SKILL.md"',
		),
	);
	assert.ok(
		install.includes(
			'install -m 644 "$pkg/skills/openbot-clone/SKILL.md" "$HOME/.codex/skills/openbot-clone/SKILL.md"',
		),
	);
	assert.ok(
		install.includes(
			'install -m 644 "$pkg/skills/openbot-clone/SKILL.md" "$HOME/.agents/skills/openbot-clone/SKILL.md"',
		),
	);
	assert.match(commands[1] ?? "", /OPENBOT_BOXD_API_KEY/);
	assert.match(
		commands[2] ?? "",
		/cat \/etc\/systemd\/system\/openbot\.service\.d\/boxd-key\.conf/,
	);
	assert.equal(
		commands.some((command) => command.includes("restart openbot")),
		false,
	);
	assert.equal(
		fake.calls.some((call) => call.method === "deleteMachine"),
		false,
	);
	assert.match(
		ctx.out.join("\n"),
		/already up to date on kind-foam; OpenBot was not restarted/,
	);
	assertNoPlaceholder(ctx, fake);
	assert.equal(machine.name, "kind-foam");
});

test("enable-clone writes the drop-in mode 600 and restarts only when changed", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake);
	addSecret(fake);
	const responder = cloneExecResponder(fake, { existingDropin: "" });
	const ctx = makeContext({ fake });

	const code = await runEnableClone(ctx, parsed("enable-clone", "kind-foam"));
	assert.equal(code, 0);
	assert.deepEqual(methodNames(fake), [
		"getMachine",
		"exec",
		"listSecrets",
		"exec",
		"exec",
		"exec",
		"exec",
	]);
	const commands = execCommands(fake);
	const catCommand = commands[2] ?? "";
	assert.match(catCommand, /boxd-key\.conf/);
	const writeCommand = commands[3] ?? "";
	assert.match(
		writeCommand,
		/install -d -m 755 \/etc\/systemd\/system\/openbot\.service\.d/,
	);
	assert.match(
		writeCommand,
		/cat > \/etc\/systemd\/system\/openbot\.service\.d\/boxd-key\.conf/,
	);
	assert.match(
		writeCommand,
		/chmod 600 \/etc\/systemd\/system\/openbot\.service\.d\/boxd-key\.conf/,
	);
	assert.equal(writeCommand.includes(PLACEHOLDER), false);
	assert.equal(
		commands[4],
		"sudo systemctl daemon-reload && sudo systemctl restart openbot",
	);
	assert.deepEqual(responder.written, [`${DROPIN_CONTENT}\n`]);
	const writeCall = fake.calls.find(
		(call) =>
			call.method === "exec" &&
			typeof call.args[1] === "string" &&
			(call.args[1] as string).includes(`cat > ${DROPIN_PATH}`),
	);
	assert.ok(writeCall);
	const meta = writeCall.args[2] as Record<string, unknown>;
	assert.equal(meta.stdinLength, `${DROPIN_CONTENT}\n`.length);
	assert.equal("stdin" in meta, false);
	const outText = ctx.out.join("\n");
	assert.match(
		outText,
		/Wrote \/etc\/systemd\/system\/openbot\.service\.d\/boxd-key\.conf \(mode 600\)/,
	);
	assert.match(outText, /running chats are interrupted/);
	assertNoPlaceholder(ctx, fake);
});

test("enable-clone uses --version REF for the CLI tarball and skill package", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake);
	addSecret(fake);
	cloneExecResponder(fake, { existingDropin: `${DROPIN_CONTENT}\n` });
	const ctx = makeContext({ fake });

	const code = await runEnableClone(
		ctx,
		parsed("enable-clone", "kind-foam", "--version", "abc1234"),
	);
	assert.equal(code, 0);
	const install = execCommands(fake)[0] ?? "";
	assert.ok(install.includes(cloneTarballUrl("abc1234")));
	assert.equal(install.includes("archive/main.tar.gz"), false);
	assert.ok(install.includes("skills/openbot-clone/SKILL.md"));
});

test("enable-clone without the account secret still installs CLI/skill and prints one-time commands", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake);
	cloneExecResponder(fake);
	const ctx = makeContext({ fake });

	const code = await runEnableClone(ctx, parsed("enable-clone", "kind-foam"));
	assert.equal(code, 1);
	assert.deepEqual(methodNames(fake), ["getMachine", "exec", "listSecrets"]);
	const outText = ctx.out.join("\n");
	assert.match(
		outText,
		/Secret OPENBOT_BOXD_API_KEY was not found in this boxd account/,
	);
	assert.match(
		outText,
		/boxd auth keys create openbot-clone --expires-in-secs=86400/,
	);
	assert.match(
		outText,
		/boxd env set OPENBOT_BOXD_API_KEY --secret --domains boxd\.sh,\*\.boxd\.sh --scope private/,
	);
	assert.match(outText, /Then re-run: boxd-openbot enable-clone kind-foam/);
	assert.match(outText, /written automatically once the secret exists/);
	assert.equal(
		execCommands(fake).some((c) => c.includes("boxd-key.conf")),
		false,
	);
	assertNoPlaceholder(ctx, fake);
});

test("enable-clone explains a missing placeholder when the secret exists", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake);
	addSecret(fake);
	cloneExecResponder(fake, { placeholder: "" });
	const ctx = makeContext({ fake });

	const code = await runEnableClone(ctx, parsed("enable-clone", "kind-foam"));
	assert.equal(code, 1);
	assert.deepEqual(methodNames(fake), [
		"getMachine",
		"exec",
		"listSecrets",
		"exec",
	]);
	const errText = ctx.err.join("\n");
	assert.match(
		errText,
		/the secret OPENBOT_BOXD_API_KEY exists, but this machine's exec environment has no \$OPENBOT_BOXD_API_KEY placeholder/,
	);
	assert.match(errText, /at exec time/);
	assert.match(errText, /created before the secret/);
	assert.match(errText, /should be there/);
	assert.match(errText, /shared/);
	assert.match(errText, /private/);
	assert.equal(
		execCommands(fake).some((c) => c.includes("boxd-key.conf")),
		false,
	);
});

test("enable-clone stops when installing the CLI fails", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake);
	addSecret(fake);
	cloneExecResponder(fake, { installExit: 1 });
	const ctx = makeContext({ fake });

	const code = await runEnableClone(ctx, parsed("enable-clone", "kind-foam"));
	assert.equal(code, 1);
	assert.deepEqual(methodNames(fake), ["getMachine", "exec"]);
	assert.match(
		ctx.err.join("\n"),
		/installing boxd-openbot for openbot on kind-foam failed/,
	);
	assert.match(ctx.err.join("\n"), /npm ERR!/);
});

test("enable-clone dry-run makes no boxd calls and shows every step", async () => {
	const ctx = makeContext({ dryRun: true });
	const code = await runEnableClone(
		ctx,
		parsed("enable-clone", "kind-foam", "--dry-run"),
	);
	assert.equal(code, 0);
	assert.equal(ctx.boxdCalls, 0);
	const outText = ctx.out.join("\n");
	assert.match(outText, /\[dry-run\] boxd machine get kind-foam --json/);
	assert.ok(outText.includes(cloneTarballUrl("main")));
	assert.match(outText, /npm install -g --prefix ~\/\.local/);
	assert.ok(outText.includes("$HOME/.claude/skills/openbot-clone/SKILL.md"));
	assert.ok(outText.includes("$HOME/.codex/skills/openbot-clone/SKILL.md"));
	assert.ok(outText.includes("$HOME/.agents/skills/openbot-clone/SKILL.md"));
	assert.match(outText, /OPENBOT_BOXD_API_KEY=<placeholder>/);
	assert.match(
		outText,
		/NODE_EXTRA_CA_CERTS=\/usr\/local\/share\/ca-certificates\/boxd-egress\.crt/,
	);
	assert.match(outText, /boxd-key\.conf/);
	assert.match(
		outText,
		/systemctl daemon-reload && sudo systemctl restart openbot/,
	);
	assert.match(outText, /chats are interrupted/);
	assert.match(
		outText,
		/boxd auth keys create openbot-clone --expires-in-secs=86400/,
	);
	assert.match(
		outText,
		/boxd env set OPENBOT_BOXD_API_KEY --secret --domains boxd\.sh,\*\.boxd\.sh --scope private/,
	);
	assert.equal(outText.includes(PLACEHOLDER), false);

	const refCtx = makeContext({ dryRun: true });
	assert.equal(
		await runEnableClone(
			refCtx,
			parsed("enable-clone", "kind-foam", "--version", "v1.2.3", "--dry-run"),
		),
		0,
	);
	assert.ok(refCtx.out.join("\n").includes(cloneTarballUrl("v1.2.3")));
});

test("create --with-clone dry-run includes the enable-clone steps", async () => {
	const ctx = makeContext({ dryRun: true });
	const code = await runCreate(
		ctx,
		parsed("create", "demo-openbot", "--with-clone", "--dry-run"),
	);
	assert.equal(code, 0);
	assert.equal(ctx.boxdCalls, 0);
	const outText = ctx.out.join("\n");
	assert.match(outText, /\[dry-run\] boxd machine new demo-openbot/);
	assert.ok(outText.includes(cloneTarballUrl("main")));
	assert.match(outText, /OPENBOT_BOXD_API_KEY=<placeholder>/);
	assert.match(outText, /NODE_EXTRA_CA_CERTS/);
	assert.match(
		outText,
		/systemctl daemon-reload && sudo systemctl restart openbot/,
	);
	assert.match(outText, /chats are interrupted/);
});

test("create --with-clone runs enable-clone after the OpenBot install", async () => {
	const fake = new FakeBoxd();
	addSecret(fake);
	const observed: Array<{ id: string; command: string; stdin?: string }> = [];
	let written = "";
	fake.onExec = (id: string, command: string, stdin?: string): ExecOutput => {
		observed.push({ id, command, stdin });
		if (command === PROBE_OPENBOT_COMMAND) {
			return ok("no\n");
		}
		if (command.includes("install-server.sh")) {
			return ok("installed\n");
		}
		if (command === OPENBOT_STATUS_COMMAND) {
			return ok(SIGNED_OUT_STATUS);
		}
		if (command.includes("npm install -g")) {
			return ok("added package\n");
		}
		if (command.includes(`printf "%s" "\${OPENBOT_BOXD_API_KEY:-}"`)) {
			return ok(PLACEHOLDER);
		}
		if (command.includes(`cat ${DROPIN_PATH}`)) {
			return ok("");
		}
		if (command.includes(`cat > ${DROPIN_PATH}`)) {
			written = stdin ?? "";
			return ok();
		}
		return ok();
	};
	const ctx = makeContext({ fake });

	const code = await runCreate(
		ctx,
		parsed("create", "demo-openbot", "--with-clone"),
	);
	assert.equal(code, 0);
	assert.equal(fake.machines.size, 1);
	assert.equal(written, `${DROPIN_CONTENT}\n`);
	const commands = execCommands(fake);
	const installServer = commands.findIndex((c) =>
		c.includes("install-server.sh"),
	);
	const verify = commands.findIndex(
		(c, index) => index > installServer && c === OPENBOT_STATUS_COMMAND,
	);
	const installCli = commands.findIndex((c) => c.includes("npm install -g"));
	const readEnv = commands.findIndex((c) =>
		c.includes(`printf "%s" "\${OPENBOT_BOXD_API_KEY:-}"`),
	);
	const catDropin = commands.findIndex((c) => c.includes(`cat ${DROPIN_PATH}`));
	const writeDropin = commands.findIndex((c) =>
		c.includes(`cat > ${DROPIN_PATH}`),
	);
	const restart = commands.findIndex((c) => c.includes("restart openbot"));
	assert.ok(installServer >= 0);
	assert.ok(verify > installServer);
	assert.ok(installCli > verify);
	assert.ok(readEnv > installCli);
	assert.ok(catDropin > readEnv);
	assert.ok(writeDropin > catDropin);
	assert.ok(restart > writeDropin);
	const outText = ctx.out.join("\n");
	assert.match(outText, /Machine demo-openbot is ready/);
	assert.match(
		outText,
		/Installed boxd-openbot and copied skills\/openbot-clone\/SKILL\.md/,
	);
	assert.match(
		outText,
		/restarted OpenBot on demo-openbot; running chats are interrupted/,
	);
	assert.ok(
		outText.includes("boxd-openbot signin") ||
			outText.includes("sudo openbot login"),
	);
	assertNoPlaceholder(ctx, fake);
});

test("create --with-clone keeps the machine when the account secret is missing", async () => {
	const fake = new FakeBoxd();
	fake.onExec = (_id: string, command: string): ExecOutput => {
		if (command === PROBE_OPENBOT_COMMAND) {
			return ok("no\n");
		}
		if (command.includes("install-server.sh")) {
			return ok("installed\n");
		}
		if (command === OPENBOT_STATUS_COMMAND) {
			return ok(SIGNED_OUT_STATUS);
		}
		if (command.includes("npm install -g")) {
			return ok();
		}
		return ok();
	};
	const ctx = makeContext({ fake });

	const code = await runCreate(
		ctx,
		parsed("create", "demo-openbot", "--with-clone"),
	);
	assert.equal(code, 1);
	assert.equal(fake.machines.size, 1);
	assert.equal(
		fake.calls.some((call) => call.method === "deleteMachine"),
		false,
	);
	const outText = ctx.out.join("\n");
	assert.match(
		outText,
		/boxd auth keys create openbot-clone --expires-in-secs=86400/,
	);
	assert.match(outText, /Then re-run: boxd-openbot enable-clone demo-openbot/);
	assert.match(outText, /Machine demo-openbot is ready/);
});

test("doctor without NAME requires /etc/boxd/vm_name", async () => {
	const ctx = makeContext({ files: {} });
	const code = await runDoctor(ctx, parsed("doctor"));
	assert.equal(code, 1);
	assert.equal(ctx.boxdCalls, 0);
	assert.match(ctx.err.join("\n"), /\/etc\/boxd\/vm_name/);
	assert.match(ctx.err.join("\n"), /doctor NAME/);
});

test("doctor inside a machine checks local clone setup and reports all ok", async () => {
	const fake = new FakeBoxd();
	const machine = await seedMachine(fake, "kind-foam");
	const home = "/var/lib/openbot";
	const files: Record<string, string> = {
		"/etc/boxd/vm_name": "kind-foam\n",
		[`${home}/.claude/skills/openbot-clone/SKILL.md`]: "skill",
		[`${home}/.codex/skills/openbot-clone/SKILL.md`]: "skill",
		[`${home}/.agents/skills/openbot-clone/SKILL.md`]: "skill",
		[EGRESS_CA_PATH]: "certificate",
	};
	const ctx = makeContext({
		fake,
		files,
		env: {
			HOME: home,
			[CLONE_SECRET_NAME]: "placeholder-value",
			NODE_EXTRA_CA_CERTS: EGRESS_CA_PATH,
		},
	});

	const code = await runDoctor(ctx, parsed("doctor"));
	assert.equal(code, 0);
	assert.deepEqual(methodNames(fake), [
		"getMachine",
		"getEgressAllow",
		"setEgressAllow",
		"listMachines",
		"getMachineLimit",
	]);
	assert.equal(fake.calls[0]?.args[0], "kind-foam");
	assert.deepEqual(fake.calls[1]?.args, [machine.id]);
	assert.deepEqual(fake.calls[2]?.args, [machine.id, []]);
	assert.deepEqual(fake.calls[3]?.args, [{}]);
	const outText = ctx.out.join("\n");
	for (const check of [
		"cli-version",
		"skill-files",
		CLONE_SECRET_NAME,
		"NODE_EXTRA_CA_CERTS",
		"boxd-reachable",
		"egress-change",
		"machine-slot",
	]) {
		assert.match(outText, new RegExp(`✓ ${check}`));
	}
	assert.match(
		outText,
		new RegExp(`boxd-openbot ${CLI_VERSION.replaceAll(".", "\\.")}`),
	);
	assert.match(outText, /may hit the org limit/);
	assert.equal(outText.includes("✗"), false);
	assert.equal(outText.includes("placeholder-value"), false);
});

test("doctor inside a machine lists failures with one-line fixes and supports --json", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake, "kind-foam");
	fake.machineLimit = { maxVms: 1, vmCount: 1 };
	fake.failNext("setEgressAllow", new Error("egress change denied"));
	const home = "/var/lib/openbot";
	const files = { "/etc/boxd/vm_name": "kind-foam\n" };
	const ctx = makeContext({
		fake,
		files,
		env: { HOME: home, NODE_EXTRA_CA_CERTS: EGRESS_CA_PATH },
	});

	const code = await runDoctor(ctx, parsed("doctor"));
	assert.equal(code, 1);
	const outText = ctx.out.join("\n");
	for (const check of [
		"skill-files",
		CLONE_SECRET_NAME,
		"NODE_EXTRA_CA_CERTS",
		"egress-change",
		"machine-slot",
	]) {
		assert.match(outText, new RegExp(`✗ ${check}`));
	}
	assert.match(outText, /✓ cli-version/);
	assert.match(outText, /✓ boxd-reachable/);
	assert.match(outText, /egress change denied/);
	assert.match(outText, /1 of 1 machine slots used; no free slot/);
	assert.match(
		outText,
		/fix: run `boxd-openbot enable-clone kind-foam` on your computer/,
	);
	assert.match(
		outText,
		/fix: create the key once: boxd auth keys create openbot-clone --expires-in-secs=86400; boxd env set OPENBOT_BOXD_API_KEY --secret --domains boxd\.sh,\*\.boxd\.sh --scope private; then run `boxd-openbot enable-clone kind-foam` on your computer/,
	);
	assert.match(outText, /fix: destroy an unused machine/);

	const jsonFake = new FakeBoxd();
	await seedMachine(jsonFake, "kind-foam");
	jsonFake.machineLimit = { maxVms: 1, vmCount: 1 };
	const jsonCtx = makeContext({
		fake: jsonFake,
		files: {
			...files,
			[`${home}/.claude/skills/openbot-clone/SKILL.md`]: "skill",
			[`${home}/.codex/skills/openbot-clone/SKILL.md`]: "skill",
			[`${home}/.agents/skills/openbot-clone/SKILL.md`]: "skill",
			[EGRESS_CA_PATH]: "certificate",
		},
		env: {
			HOME: home,
			[CLONE_SECRET_NAME]: "json-placeholder-value",
			NODE_EXTRA_CA_CERTS: EGRESS_CA_PATH,
		},
		json: false,
	});
	const jsonCode = await runDoctor(jsonCtx, parsed("doctor", "--json"));
	assert.equal(jsonCode, 1);
	assert.equal(jsonCtx.out.length, 1);
	const parsedJson = JSON.parse(jsonCtx.out[0] ?? "{}") as {
		checks: Array<{
			name: string;
			ok: boolean;
			detail: string;
			fix: string;
		}>;
	};
	assert.ok(Array.isArray(parsedJson.checks));
	const slot = parsedJson.checks.find((check) => check.name === "machine-slot");
	assert.ok(slot);
	assert.equal(slot.ok, false);
	assert.match(slot.detail, /no free slot/);
	assert.match(slot.fix, /destroy an unused machine/);
	const cli = parsedJson.checks.find((check) => check.name === "cli-version");
	assert.ok(cli);
	assert.equal(cli.ok, true);
	assert.equal(jsonCtx.out[0]?.includes("json-placeholder-value"), false);
});

test("doctor NAME checks a remote machine as openbot and the account secret", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake, "kind-foam");
	fake.secrets.push(CLONE_SECRET_NAME);
	const observed: Array<{ command: string; stdin?: string }> = [];
	fake.onExec = (_id: string, command: string, stdin?: string): ExecOutput => {
		observed.push({ command, stdin });
		if (command.includes("boxd-openbot") && command.includes("--version")) {
			return ok(`boxd-openbot ${CLI_VERSION}\n`);
		}
		if (command.includes(".claude/skills/openbot-clone/SKILL.md")) {
			return ok();
		}
		if (command.includes(`cat ${DROPIN_PATH}`)) {
			return ok(`${DROPIN_CONTENT}\n`);
		}
		return ok();
	};
	const ctx = makeContext({ fake });

	const code = await runDoctor(ctx, parsed("doctor", "kind-foam"));
	assert.equal(code, 0);
	assert.deepEqual(methodNames(fake), [
		"getMachine",
		"exec",
		"exec",
		"exec",
		"listSecrets",
	]);
	const commands = execCommands(fake);
	assert.match(
		commands[0] ?? "",
		/^sudo -u openbot -H bash -lc '~\/\.local\/bin\/boxd-openbot --version'/,
	);
	assert.match(commands[1] ?? "", /^sudo -u openbot -H bash -lc 'for f in/);
	assert.ok(
		(commands[1] ?? "").includes(".claude/skills/openbot-clone/SKILL.md"),
	);
	assert.ok(
		(commands[1] ?? "").includes(".codex/skills/openbot-clone/SKILL.md"),
	);
	assert.ok(
		(commands[1] ?? "").includes(".agents/skills/openbot-clone/SKILL.md"),
	);
	assert.match(
		commands[2] ?? "",
		/sudo cat \/etc\/systemd\/system\/openbot\.service\.d\/boxd-key\.conf/,
	);
	for (const entry of observed) {
		assert.equal(entry.stdin, undefined);
	}
	const outText = ctx.out.join("\n");
	for (const check of [
		"cli-version",
		"skill-files",
		"service-environment",
		"account-secret",
	]) {
		assert.match(outText, new RegExp(`✓ ${check}`));
	}
	assert.match(
		outText,
		/secret OPENBOT_BOXD_API_KEY exists in the boxd account/,
	);
	assert.equal(outText.includes("✗"), false);
	assertNoPlaceholder(ctx, fake);
});

test("doctor NAME reports remote failures and account secret as JSON", async () => {
	const fake = new FakeBoxd();
	await seedMachine(fake, "kind-foam");
	fake.onExec = (_id: string, command: string): ExecOutput => {
		if (command.includes("boxd-openbot") && command.includes("--version")) {
			return { stdout: "", stderr: "command not found\n", exitCode: 127 };
		}
		if (command.includes(".claude/skills/openbot-clone/SKILL.md")) {
			return {
				stdout: "missing .codex/skills/openbot-clone/SKILL.md\n",
				stderr: "",
				exitCode: 1,
			};
		}
		if (command.includes(`cat ${DROPIN_PATH}`)) {
			return ok("[Service]\nEnvironment=ONLY_ONE=1\n");
		}
		return ok();
	};
	const ctx = makeContext({ fake });

	const code = await runDoctor(ctx, parsed("doctor", "kind-foam", "--json"));
	assert.equal(code, 1);
	assert.equal(ctx.out.length, 1);
	const parsedJson = JSON.parse(ctx.out[0] ?? "{}") as {
		checks: Array<{
			name: string;
			ok: boolean;
			detail: string;
			fix: string;
		}>;
	};
	assert.equal(parsedJson.checks.length, 4);
	for (const check of parsedJson.checks) {
		assert.equal(check.ok, false);
		assert.ok(check.fix.includes("boxd-openbot enable-clone kind-foam"));
		assert.equal(typeof check.detail, "string");
	}
	const secretCheck = parsedJson.checks.find(
		(check) => check.name === "account-secret",
	);
	assert.ok(secretCheck);
	assert.match(
		secretCheck.fix,
		/boxd auth keys create openbot-clone --expires-in-secs=86400/,
	);
	assert.match(
		secretCheck.fix,
		/--domains boxd\.sh,\*\.boxd\.sh --scope private/,
	);
	const dropinCheck = parsedJson.checks.find(
		(check) => check.name === "service-environment",
	);
	assert.ok(dropinCheck);
	assert.match(
		dropinCheck.detail,
		/OPENBOT_BOXD_API_KEY and NODE_EXTRA_CA_CERTS/,
	);
});

test("enableCloneFix and cloneTarballUrl helpers", () => {
	assert.equal(
		cloneTarballUrl("main"),
		"https://github.com/vkieling/boxd-openbot/archive/main.tar.gz",
	);
	assert.match(
		enableCloneFix("kind-foam"),
		/boxd-openbot enable-clone kind-foam/,
	);
});
