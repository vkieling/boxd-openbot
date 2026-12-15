// Pure helpers for OpenBot server names, install commands, claims, status
// parsing and machine formatting. Nothing here touches the network, the
// filesystem or the boxd API.

import {
	type BoxdApi,
	type CommandContext,
	type MachineInfo,
	OPENBOT_INSTALL_URL,
} from "./types.ts";

const SERVER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*[A-Za-z0-9]$/;
const MACHINE_NAME_RE = /^[A-Za-z0-9._][A-Za-z0-9._-]*$/;
const SNAPSHOT_REF_RE = /^[A-Za-z0-9._@:][A-Za-z0-9._@:-]*$/;
const CLAIM_RE = /^[A-Za-z0-9_-]+$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DISPLAY_SIZE_RE = /^\d+x\d+$/;

/** Command run inside the VM to check whether `openbot` is on PATH. */
export const PROBE_OPENBOT_COMMAND =
	"command -v openbot >/dev/null 2>&1 && echo yes || echo no";

/** Command run inside the VM to verify the installation. */
export const OPENBOT_STATUS_COMMAND = "sudo openbot status";

/** Restart OpenBot with its current (restored) network egress. */
export const RESTART_OPENBOT_COMMAND = "sudo systemctl restart openbot";

/**
 * True when `openbot status` explicitly shows the server is signed out and
 * unconfigured, with no loading/error state in those lines. OpenBot's account
 * connection is still settling while either line says loading or error, and a
 * one-time claim sent then is refused.
 */
export function isReadyForClaimOutput(stdout: string): boolean {
	let account: string | undefined;
	let server: string | undefined;
	for (const rawLine of stdout.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) {
			continue;
		}
		const accountMatch = /^Account:\s*(.*)$/i.exec(line);
		if (accountMatch) {
			account = (accountMatch[1] ?? "").trim();
			continue;
		}
		const serverMatch = /^Server:\s*(.*)$/i.exec(line);
		if (serverMatch) {
			server = (serverMatch[1] ?? "").trim();
		}
	}
	if (account === undefined || server === undefined) {
		return false;
	}
	if (/loading|error/i.test(account) || /loading|error/i.test(server)) {
		return false;
	}
	return /^signed\s+out\b/i.test(account) && /^unconfigured\b/i.test(server);
}

export interface WaitUntilReadyForClaimOptions {
	timeoutMs?: number;
	intervalMs?: number;
	stableCount?: number;
	sleep?: (ms: number) => Promise<void>;
}

/** Mutable default sleep so tests can make polling instant. */
export const waitDeps = {
	sleep: (ms: number): Promise<void> =>
		new Promise<void>((resolve) => {
			setTimeout(resolve, ms);
		}),
};

/**
 * Poll `sudo openbot status` on a machine until it shows signed out and
 * unconfigured for `stableCount` consecutive polls, or `timeoutMs` elapses.
 * Returns true when the server is ready for a one-time claim.
 */
export async function waitUntilReadyForClaim(
	api: BoxdApi,
	id: string,
	options: WaitUntilReadyForClaimOptions = {},
): Promise<boolean> {
	const timeoutMs = Math.max(0, options.timeoutMs ?? 90_000);
	const intervalMs = Math.max(1, options.intervalMs ?? 2_000);
	const stableCount = Math.max(1, Math.floor(options.stableCount ?? 3));
	const sleep = options.sleep ?? waitDeps.sleep;
	const started = Date.now();
	let slept = 0;
	let stable = 0;
	for (;;) {
		let ready = false;
		try {
			const result = await api.exec(id, OPENBOT_STATUS_COMMAND);
			ready = result.exitCode === 0 && isReadyForClaimOutput(result.stdout);
		} catch {
			ready = false;
		}
		if (ready) {
			stable += 1;
			if (stable >= stableCount) {
				return true;
			}
		} else {
			stable = 0;
		}
		if (Date.now() - started >= timeoutMs || slept >= timeoutMs) {
			return false;
		}
		await sleep(intervalMs);
		slept += intervalMs;
	}
}

/**
 * OpenBot server names are 6 to 32 characters, start and end alphanumeric,
 * and contain only letters, digits, '.', '_' or '-'.
 */
export function isValidServerName(name: string): boolean {
	return name.length >= 6 && name.length <= 32 && SERVER_NAME_RE.test(name);
}

export function isValidMachineName(name: string): boolean {
	return MACHINE_NAME_RE.test(name);
}

export function isValidSnapshotRef(ref: string): boolean {
	return SNAPSHOT_REF_RE.test(ref);
}

export interface InstallCommandOptions {
	withClaim?: boolean;
	name?: string;
	displaySize?: string;
}

/**
 * Build the remote bash command that installs OpenBot inside the machine.
 *
 * With a claim, the command consumes the first stdin line (`OPENBOT_CLAIM=...`,
 * fed by boxd exec's stdin) and prepends it to the downloaded installer before
 * piping both into `sudo bash -s`. The claim never appears in this string and
 * never travels in argv or the environment.
 */
export function installCommand(options: InstallCommandOptions): string {
	const installArgs: string[] = [];
	if (options.withClaim && options.name && isValidServerName(options.name)) {
		installArgs.push("--name", options.name);
	}
	if (options.displaySize !== undefined && options.displaySize !== "") {
		if (!DISPLAY_SIZE_RE.test(options.displaySize)) {
			throw new Error(
				`invalid display size '${options.displaySize}' (use WIDTHxHEIGHT, e.g. 1920x1080)`,
			);
		}
		installArgs.push("--display-size", options.displaySize);
	}
	const bash =
		installArgs.length > 0
			? `sudo bash -s -- ${installArgs.join(" ")}`
			: "sudo bash -s";
	const fetch = `curl -fsSL ${OPENBOT_INSTALL_URL}`;
	if (options.withClaim) {
		return `{ head -n1; ${fetch}; } | ${bash}`;
	}
	return `${fetch} | ${bash}`;
}

export interface ClaimSource {
	file?: string;
	envVar?: string;
}

/**
 * Read a one-time OpenBot claim from a file (first line) or an environment
 * variable. The claim is trimmed, validated as a single [A-Za-z0-9_-] token,
 * and never included in error messages.
 */
export async function readClaim(
	ctx: CommandContext,
	source: ClaimSource,
): Promise<string> {
	const file = source.file;
	const envVar = source.envVar;
	const hasFile = file !== undefined && file !== "";
	const hasEnv = envVar !== undefined && envVar !== "";
	if (hasFile && hasEnv) {
		throw new Error("use only one of --claim-file and --claim-env");
	}
	if (!hasFile && !hasEnv) {
		throw new Error("no claim source given (use --claim-file or --claim-env)");
	}
	if (hasFile) {
		const path = file as string;
		let content: string;
		try {
			content = await ctx.readFile(path);
		} catch (error) {
			const code =
				typeof error === "object" && error !== null && "code" in error
					? (error as { code?: unknown }).code
					: undefined;
			if (code === "ENOENT") {
				throw new Error(`claim file does not exist: ${path}`);
			}
			throw new Error(`could not read claim file: ${path}`);
		}
		const firstLine = content.split(/\r?\n/, 1)[0] ?? "";
		const claim = firstLine.trim();
		if (!claim) {
			throw new Error(`claim file is empty: ${path}`);
		}
		if (!CLAIM_RE.test(claim)) {
			throw new Error(
				`claim file ${path} does not contain a single valid claim token`,
			);
		}
		return claim;
	}
	const name = envVar as string;
	if (!ENV_NAME_RE.test(name)) {
		throw new Error(
			`invalid environment variable name '${name}' for --claim-env`,
		);
	}
	const raw = ctx.env[name];
	if (raw === undefined || raw === "") {
		throw new Error(`environment variable ${name} is not set or is empty`);
	}
	const claim = raw.replace(/[\r\n]/g, "").trim();
	if (!claim) {
		throw new Error(`environment variable ${name} is empty`);
	}
	if (!CLAIM_RE.test(claim)) {
		throw new Error(
			`environment variable ${name} does not contain a single valid claim token`,
		);
	}
	return claim;
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Replace every occurrence of secret in text with `<redacted>`. */
export function redact(text: string, secret: string | undefined): string {
	if (!secret) {
		return text;
	}
	return text.split(secret).join("<redacted>");
}

export interface OpenbotStatus {
	version?: string;
	account?: string;
	server?: string;
	signedIn: boolean;
}

/**
 * Parse the output of `openbot status`, e.g.:
 *
 *   OpenBot 0.89.0
 *   Account: user@example.com
 *   Server: boxd-kind-foam (online)
 *   Memory: 3045 MiB free of 3544 MiB (ok)
 *   Turns at the same time: at most 2
 */
export function parseStatus(stdout: string): OpenbotStatus {
	const status: OpenbotStatus = { signedIn: false };
	for (const rawLine of stdout.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) {
			continue;
		}
		const versionMatch =
			/^OpenBot\s+v?(\S+)/i.exec(line) ?? /^Version:\s*v?(\S+)/i.exec(line);
		if (versionMatch?.[1] !== undefined) {
			if (status.version === undefined) {
				status.version = versionMatch[1];
			}
			continue;
		}
		const accountMatch = /^Account:\s*(.*)$/i.exec(line);
		if (accountMatch) {
			const value = (accountMatch[1] ?? "").trim();
			if (!/^signed\s+out/i.test(value) && /\S+@\S+/.test(value)) {
				status.account = value;
				status.signedIn = true;
			}
			continue;
		}
		const serverMatch = /^Server:\s*(.*)$/i.exec(line);
		if (serverMatch) {
			const value = (serverMatch[1] ?? "").trim();
			if (value) {
				status.server = value;
			}
		}
	}
	return status;
}

/**
 * Remote command that lists loaded OpenBot systemd units, falling back to
 * `openbot.service` when detection finds nothing.
 */
export function detectUnitsCommand(): string {
	return "units=$(systemctl list-units --all --no-legend --plain 2>/dev/null | awk '$1 == \"openbot.service\" || $1 ~ /^openbot-update/ {print $1}'); if [ -n \"$units\" ]; then printf '%s\\n' $units; else echo openbot.service; fi";
}

/**
 * Turn a delete-after value into seconds or a cron expression:
 * `3600`, `90m`, `2h`, `7d` -> seconds; a cron string with spaces -> cron.
 */
export function parseDuration(input: string): number | string {
	const value = input.trim();
	if (!value) {
		throw new Error(
			"--delete-after needs a non-empty duration or cron expression",
		);
	}
	if (value.startsWith("-")) {
		throw new Error("--delete-after value must not start with '-'");
	}
	if (/\s/.test(value)) {
		return value;
	}
	const match = /^(\d+)([smhd]?)$/i.exec(value);
	if (!match) {
		throw new Error(
			`invalid duration '${input}' (use seconds like 3600, or 90m, 2h, 7d, or a cron expression like "0 18 * * *")`,
		);
	}
	const amount = Number(match[1]);
	const unit = (match[2] ?? "").toLowerCase();
	const factor =
		unit === "d" ? 86400 : unit === "h" ? 3600 : unit === "m" ? 60 : 1;
	const seconds = amount * factor;
	if (!Number.isSafeInteger(seconds) || seconds <= 0) {
		throw new Error(
			`invalid duration '${input}' (must be a positive number of seconds, minutes, hours or days)`,
		);
	}
	return seconds;
}

const GIB = 1024 ** 3;

/** Format vCPU/memory as a boxd size like `2x8` (or `-` when unknown). */
export function formatSize(
	vcpu: number | null | undefined,
	memoryBytes: number | null | undefined,
): string {
	if (
		vcpu === null ||
		vcpu === undefined ||
		memoryBytes === null ||
		memoryBytes === undefined ||
		memoryBytes <= 0
	) {
		return "-";
	}
	return `${vcpu}x${Math.round(memoryBytes / GIB)}`;
}

export function machineSize(machine: MachineInfo): string {
	return formatSize(machine.vcpu, machine.memoryBytes);
}

export function displayUrl(url: string | null | undefined): string {
	if (!url) {
		return "-";
	}
	return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

export function formatDeleteAfter(machine: MachineInfo): string {
	return machine.deleteAt ? machine.deleteAt.toISOString() : "-";
}

export function machineToJson(machine: MachineInfo): Record<string, unknown> {
	return {
		id: machine.id,
		name: machine.name,
		status: machine.status,
		size: machineSize(machine),
		region: machine.region,
		vcpu: machine.vcpu,
		memoryBytes: machine.memoryBytes,
		labels: machine.labels,
		url: machine.url,
		sshAlias: machine.sshAlias,
		deleteAt: machine.deleteAt ? machine.deleteAt.toISOString() : null,
		source: machine.source,
	};
}
