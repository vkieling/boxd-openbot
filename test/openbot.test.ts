import assert from "node:assert/strict";
import { test } from "node:test";
import {
	detectUnitsCommand,
	formatSize,
	installCommand,
	isReadyForClaimOutput,
	isValidServerName,
	machineToJson,
	OPENBOT_STATUS_COMMAND,
	parseDuration,
	parseStatus,
	readClaim,
	redact,
	waitUntilReadyForClaim,
} from "../src/openbot.ts";
import { LABELS, type MachineInfo, OPENBOT_INSTALL_URL } from "../src/types.ts";
import { FakeBoxd } from "./fake.ts";
import { makeContext } from "./helpers.ts";

const LOADING_STATUS = `OpenBot 0.89.0
Account: loading
Server: loading
`;

const ERROR_STATUS = `OpenBot 0.89.0
Account: signed out. Sign in with: openbot login
Server: boxd-kind-foam (error)
`;

const READY_STATUS = `OpenBot 0.89.0
Account: signed out. Sign in with: openbot login
Server: unconfigured
`;

function statusResult(stdout: string) {
	return { stdout, stderr: "", exitCode: 0 };
}

test("isValidServerName enforces OpenBot's 6-32 character rules", () => {
	assert.equal(isValidServerName("abcdef"), true);
	assert.equal(isValidServerName("my-openbot"), true);
	assert.equal(isValidServerName("A1.b_c-d"), true);
	assert.equal(isValidServerName(`${"a".repeat(31)}b`), true);

	assert.equal(isValidServerName("short"), false);
	assert.equal(isValidServerName("a".repeat(33)), false);
	assert.equal(isValidServerName("-start1"), false);
	assert.equal(isValidServerName("end123-"), false);
	assert.equal(isValidServerName(".start1"), false);
	assert.equal(isValidServerName("has space"), false);
	assert.equal(isValidServerName("has/slash"), false);
	assert.equal(isValidServerName("under_score"), true);
	assert.equal(isValidServerName(""), false);
});

test("installCommand builds the remote command with claim on stdin only", () => {
	const noClaim = installCommand({ withClaim: false });
	assert.equal(noClaim, `curl -fsSL ${OPENBOT_INSTALL_URL} | sudo bash -s`);
	assert.equal(noClaim.includes("head -n1"), false);

	const namedWithoutClaim = installCommand({
		withClaim: false,
		name: "my-openbot",
	});
	assert.equal(namedWithoutClaim.includes("--name"), false);

	const withClaim = installCommand({ withClaim: true });
	assert.equal(
		withClaim,
		`{ head -n1; curl -fsSL ${OPENBOT_INSTALL_URL}; } | sudo bash -s`,
	);

	const named = installCommand({ withClaim: true, name: "my-openbot" });
	assert.equal(
		named,
		`{ head -n1; curl -fsSL ${OPENBOT_INSTALL_URL}; } | sudo bash -s -- --name my-openbot`,
	);

	const shortName = installCommand({ withClaim: true, name: "short" });
	assert.equal(shortName.includes("--name"), false);

	const withDisplay = installCommand({
		withClaim: true,
		name: "my-openbot",
		displaySize: "1920x1080",
	});
	assert.equal(
		withDisplay,
		`{ head -n1; curl -fsSL ${OPENBOT_INSTALL_URL}; } | sudo bash -s -- --name my-openbot --display-size 1920x1080`,
	);

	const displayOnly = installCommand({
		withClaim: false,
		displaySize: "1280x800",
	});
	assert.equal(
		displayOnly,
		`curl -fsSL ${OPENBOT_INSTALL_URL} | sudo bash -s -- --display-size 1280x800`,
	);

	assert.throws(
		() => installCommand({ withClaim: false, displaySize: "huge" }),
		/invalid display size/,
	);
});

test("redact replaces every occurrence and is a no-op for empty secrets", () => {
	assert.equal(
		redact("a secret and secret again", "secret"),
		"a <redacted> and <redacted> again",
	);
	assert.equal(redact("just text", ""), "just text");
	assert.equal(redact("just text", undefined), "just text");
});

test("parseStatus reads version, account, server and signed-in state", () => {
	const signedIn = parseStatus(`OpenBot 0.89.0
Account: user@example.com
Server: boxd-kind-foam (online)
Memory: 3045 MiB free of 3544 MiB (ok)
Turns at the same time: at most 2
`);
	assert.deepEqual(signedIn, {
		version: "0.89.0",
		account: "user@example.com",
		server: "boxd-kind-foam (online)",
		signedIn: true,
	});

	const signedOut = parseStatus(`OpenBot 0.89.0
Account: signed out. Sign in with: openbot login
Server: boxd-kind-foam (online)
`);
	assert.equal(signedOut.version, "0.89.0");
	assert.equal(signedOut.signedIn, false);
	assert.equal(signedOut.account, undefined);
	assert.equal(signedOut.server, "boxd-kind-foam (online)");

	const unconfigured = parseStatus(`OpenBot 0.89.0
Account: signed out. Sign in with: openbot login
Server: unconfigured
`);
	assert.equal(unconfigured.signedIn, false);
	assert.equal(unconfigured.server, "unconfigured");

	const empty = parseStatus("");
	assert.deepEqual(empty, { signedIn: false });

	const versionLine = parseStatus("Version: 1.2.3\r\nAccount: a@b.co\r\n");
	assert.equal(versionLine.version, "1.2.3");
	assert.equal(versionLine.account, "a@b.co");
	assert.equal(versionLine.signedIn, true);
});

test("parseStatus treats loading/error lines as signed out, not signed in", () => {
	assert.equal(parseStatus(LOADING_STATUS).signedIn, false);
	const errored = parseStatus(ERROR_STATUS);
	assert.equal(errored.signedIn, false);
	assert.equal(errored.server, "boxd-kind-foam (error)");
	assert.equal(parseStatus(READY_STATUS).signedIn, false);
});

test("isReadyForClaimOutput requires signed out and unconfigured without loading/error", () => {
	assert.equal(isReadyForClaimOutput(READY_STATUS), true);
	assert.equal(
		isReadyForClaimOutput(`OpenBot 0.89.0
Account: signed out
Server: unconfigured
`),
		true,
	);
	assert.equal(isReadyForClaimOutput(LOADING_STATUS), false);
	assert.equal(isReadyForClaimOutput(ERROR_STATUS), false);
	assert.equal(
		isReadyForClaimOutput(`Account: signed out (loading)
Server: unconfigured
`),
		false,
	);
	assert.equal(
		isReadyForClaimOutput(`Account: signed out
Server: unconfigured error
`),
		false,
	);
	assert.equal(
		isReadyForClaimOutput(`Account: signed out
Server: boxd-kind-foam (online)
`),
		false,
	);
	assert.equal(isReadyForClaimOutput(""), false);
});

test("waitUntilReadyForClaim needs 3 consecutive ready polls and resets on non-ready", async () => {
	const fake = new FakeBoxd();
	const machine = await fake.createMachine({
		name: "demo-openbot",
		labels: { ...LABELS },
	});
	const sequence = [
		LOADING_STATUS,
		ERROR_STATUS,
		READY_STATUS,
		READY_STATUS,
		READY_STATUS,
	];
	let index = 0;
	let execCalls = 0;
	fake.onExec = (_id: string, command: string) => {
		assert.equal(command, OPENBOT_STATUS_COMMAND);
		execCalls += 1;
		const next = sequence[index] ?? READY_STATUS;
		index += 1;
		return statusResult(next);
	};
	const sleeps: number[] = [];
	const ready = await waitUntilReadyForClaim(fake, machine.id, {
		timeoutMs: 10_000,
		intervalMs: 2_000,
		stableCount: 3,
		sleep: async (ms) => {
			sleeps.push(ms);
		},
	});
	assert.equal(ready, true);
	assert.equal(execCalls, 5);
	assert.deepEqual(sleeps, [2_000, 2_000, 2_000, 2_000]);

	const fakeReset = new FakeBoxd();
	const machineReset = await fakeReset.createMachine({
		name: "demo-reset",
		labels: { ...LABELS },
	});
	const resetSequence = [
		READY_STATUS,
		READY_STATUS,
		ERROR_STATUS,
		READY_STATUS,
		READY_STATUS,
		READY_STATUS,
	];
	let resetIndex = 0;
	let resetCalls = 0;
	fakeReset.onExec = () => {
		resetCalls += 1;
		const next = resetSequence[resetIndex] ?? READY_STATUS;
		resetIndex += 1;
		return statusResult(next);
	};
	const resetReady = await waitUntilReadyForClaim(fakeReset, machineReset.id, {
		timeoutMs: 10_000,
		intervalMs: 10,
		stableCount: 3,
		sleep: async () => {},
	});
	assert.equal(resetReady, true);
	assert.equal(resetCalls, 6);
});

test("waitUntilReadyForClaim returns false on timeout", async () => {
	const fake = new FakeBoxd();
	const machine = await fake.createMachine({
		name: "demo-timeout",
		labels: { ...LABELS },
	});
	let execCalls = 0;
	fake.onExec = () => {
		execCalls += 1;
		return statusResult(LOADING_STATUS);
	};
	const ready = await waitUntilReadyForClaim(fake, machine.id, {
		timeoutMs: 35,
		intervalMs: 10,
		stableCount: 3,
		sleep: async () => {},
	});
	assert.equal(ready, false);
	assert.ok(execCalls >= 3);
});

test("detectUnitsCommand finds openbot units and defaults to openbot.service", () => {
	const command = detectUnitsCommand();
	assert.match(command, /systemctl list-units/);
	assert.match(command, /openbot/);
	assert.match(command, /openbot\.service/);
	assert.match(command, /openbot-update/);
});

test("parseDuration returns seconds or a cron expression", () => {
	assert.equal(parseDuration("3600"), 3600);
	assert.equal(parseDuration("90m"), 90 * 60);
	assert.equal(parseDuration("2h"), 2 * 60 * 60);
	assert.equal(parseDuration("7d"), 7 * 24 * 60 * 60);
	assert.equal(parseDuration(" 2H "), 7200);
	assert.equal(parseDuration("0 18 * * *"), "0 18 * * *");
	assert.equal(parseDuration("*/5 * * * *"), "*/5 * * * *");

	assert.throws(() => parseDuration(""), /non-empty/);
	assert.throws(() => parseDuration("-2h"), /must not start/);
	assert.throws(() => parseDuration("0"), /invalid duration/);
	assert.throws(() => parseDuration("soon"), /invalid duration/);
	assert.throws(() => parseDuration("1w"), /invalid duration/);
});

test("readClaim trims a claim file or environment variable", async () => {
	const fileCtx = makeContext({
		files: { "claim.txt": "  claim_ABC-123  \nsecond line\n" },
	});
	assert.equal(
		await readClaim(fileCtx, { file: "claim.txt" }),
		"claim_ABC-123",
	);

	const envCtx = makeContext({ env: { OPENBOT_CLAIM: "  env_claim-9\r\n" } });
	assert.equal(
		await readClaim(envCtx, { envVar: "OPENBOT_CLAIM" }),
		"env_claim-9",
	);
});

test("readClaim validates sources without leaking the value", async () => {
	await assert.rejects(
		readClaim(makeContext({ files: {} }), { file: "missing.txt" }),
		(error: Error) => {
			assert.match(error.message, /claim file does not exist: missing\.txt/);
			return true;
		},
	);
	await assert.rejects(
		readClaim(makeContext({ files: { f: "   \n" } }), { file: "f" }),
		/claim file is empty: f/,
	);
	await assert.rejects(
		readClaim(makeContext({ env: {} }), { envVar: "OPENBOT_CLAIM" }),
		/environment variable OPENBOT_CLAIM is not set or is empty/,
	);
	await assert.rejects(
		readClaim(makeContext({ env: { X: "   " } }), { envVar: "X" }),
		/environment variable X is empty/,
	);
	await assert.rejects(
		readClaim(makeContext({ env: { X: "a" } }), { envVar: "1BAD" }),
		/invalid environment variable name/,
	);
	await assert.rejects(
		readClaim(makeContext({ files: { f: "a" }, env: { X: "a" } }), {
			file: "f",
			envVar: "X",
		}),
		/use only one of --claim-file and --claim-env/,
	);
	await assert.rejects(readClaim(makeContext(), {}), /no claim source given/);

	const badFileValue = "bad value; rm -rf /";
	await assert.rejects(
		readClaim(makeContext({ files: { f: badFileValue } }), { file: "f" }),
		(error: Error) => {
			assert.match(error.message, /valid claim token/);
			assert.equal(error.message.includes(badFileValue), false);
			return true;
		},
	);
	const badEnvValue = "bad$value";
	await assert.rejects(
		readClaim(makeContext({ env: { X: badEnvValue } }), { envVar: "X" }),
		(error: Error) => {
			assert.match(error.message, /valid claim token/);
			assert.equal(error.message.includes(badEnvValue), false);
			return true;
		},
	);
});

test("machine formatting helpers", () => {
	assert.equal(formatSize(2, 8 * 1024 ** 3), "2x8");
	assert.equal(formatSize(8, 32 * 1024 ** 3), "8x32");
	assert.equal(formatSize(null, null), "-");
	assert.equal(formatSize(2, null), "-");

	const machine: MachineInfo = {
		id: "vm-1",
		name: "demo-openbot",
		status: "running",
		region: "us",
		vcpu: 2,
		memoryBytes: 8 * 1024 ** 3,
		labels: { ...LABELS },
		url: "https://demo-openbot.boxd.sh",
		sshAlias: "demo-openbot.boxd",
		deleteAt: new Date("2027-01-01T00:00:00.000Z"),
		source: "standalone",
	};
	assert.deepEqual(machineToJson(machine), {
		id: "vm-1",
		name: "demo-openbot",
		status: "running",
		size: "2x8",
		region: "us",
		vcpu: 2,
		memoryBytes: 8 * 1024 ** 3,
		labels: { ...LABELS },
		url: "https://demo-openbot.boxd.sh",
		sshAlias: "demo-openbot.boxd",
		deleteAt: "2027-01-01T00:00:00.000Z",
		source: "standalone",
	});
});
