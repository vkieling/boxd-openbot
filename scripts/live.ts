// End-to-end test against real boxd. Creates two 1x4 machines (a server and a
// fork of it), checks them, and deletes both. Every machine also carries a
// one-hour delete-after timer, so nothing outlives a crashed run.
//
//   BOXD_E2E=1 BOXD_API_KEY=bxd_... npm run test:live
//
// Cost: two 1 vCPU / 4 GiB machines for about 10 minutes.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { createBoxdApi } from "../src/boxd.ts";

const run = promisify(execFile);

if (process.env.BOXD_E2E !== "1") {
	console.log(
		"skipped: set BOXD_E2E=1 to run against real boxd (creates machines)",
	);
	process.exit(0);
}

const CLI = ["dist/cli.js"];
const id = randomBytes(3).toString("hex");
const server = `bo-live-${id}`;
const fork = `bo-live-${id}-fork`;
const created: string[] = [];

async function cli(...args: string[]): Promise<string> {
	const started = Date.now();
	const { stdout, stderr } = await run(process.execPath, [...CLI, ...args], {
		maxBuffer: 16 * 1024 * 1024,
		timeout: 15 * 60 * 1000,
	});
	const secs = ((Date.now() - started) / 1000).toFixed(1);
	console.log(`$ boxd-openbot ${args.join(" ")}   (${secs}s)`);
	if (stderr.trim()) console.log(stderr.trim());
	return stdout;
}

async function main(): Promise<void> {
	// 1. create: boots, installs OpenBot, checkpoints
	created.push(server);
	const out = await cli(
		"create",
		server,
		"--size",
		"1x4",
		"--delete-after",
		"1h",
	);
	assert.match(out, /sudo openbot login/, "create prints sign-in steps");

	// 2. status: OpenBot installed, not signed in
	const status = JSON.parse(await cli("--json", "status", server));
	assert.equal(status.status, "running");
	assert.equal(status.vcpu, 1);
	assert.equal(status.labels.app, "openbot");
	assert.equal(status.labels["created-by"], "boxd-openbot");
	assert.ok(status.openbot.version, "openbot status reports a version");
	assert.equal(status.openbot.signedIn, false);

	// 3. fork: a running copy, OpenBot included. Skipped when the org's machine
	// limit has no room for a second machine (accounts without a payment method).
	let forkedOk = false;
	created.push(fork);
	try {
		await cli("fork", server, fork, "--delete-after", "1h");
		forkedOk = true;
	} catch (err) {
		const msg = String((err as { stderr?: string }).stderr ?? err);
		if (!/can have \d+ machines|machine limit|quota/i.test(msg)) throw err;
		created.splice(created.indexOf(fork), 1);
		console.log("fork: skipped, the org's machine limit is reached");
	}
	if (forkedOk) {
		const forked = JSON.parse(await cli("--json", "status", fork));
		assert.equal(forked.status, "running");
		assert.match(forked.source, /^fork\//);
		assert.ok(forked.openbot.version, "the fork has OpenBot installed");
	}

	// 4. list shows our machines
	const listed: { name: string }[] = JSON.parse(await cli("--json", "list"));
	const names = listed.map((m) => m.name);
	assert.ok(names.includes(server), "list shows the server");
	if (forkedOk) assert.ok(names.includes(fork), "list shows the fork");

	// 5. logs answer
	const logs = await cli("logs", server, "-n", "5");
	assert.ok(logs.trim().length > 0, "logs print something");

	// 6. destroy both
	for (const name of forkedOk ? [fork, server] : [server]) {
		await cli("destroy", name, "-y");
		created.splice(created.indexOf(name), 1);
	}
	console.log("\nlive test passed");
}

async function cleanup(): Promise<void> {
	if (created.length === 0) return;
	const boxd = createBoxdApi();
	for (const name of created) {
		try {
			const m = await boxd.getMachine(name);
			await boxd.deleteMachine(m.id);
			console.log(`cleanup: deleted ${name}`);
		} catch (err) {
			console.log(`cleanup: ${name}: ${(err as Error).message}`);
		}
	}
	await boxd.close();
}

try {
	await main();
} catch (err) {
	process.exitCode = 1;
	console.error(err);
} finally {
	await cleanup();
}
