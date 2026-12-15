import { flagString, type ParsedArgs } from "../args.ts";
import { errorMessage, isValidMachineName, redact } from "../openbot.ts";
import type {
	BoxdApi,
	CommandContext,
	ExecOutput,
	MachineInfo,
} from "../types.ts";
import { CLI_VERSION } from "../version.ts";

export const CLONE_SECRET_NAME = "OPENBOT_BOXD_API_KEY";
export const EGRESS_CA_PATH =
	"/usr/local/share/ca-certificates/boxd-egress.crt";
export const DROPIN_PATH =
	"/etc/systemd/system/openbot.service.d/boxd-key.conf";
export const DEFAULT_CLONE_REF = "main";
export const CLONE_TARBALL_BASE =
	"https://github.com/vkieling/boxd-openbot/archive";

export function cloneTarballUrl(ref: string): string {
	return `${CLONE_TARBALL_BASE}/${ref}.tar.gz`;
}

export function isValidCloneRef(ref: string): boolean {
	return /^[A-Za-z0-9._-]+$/.test(ref);
}

/** One-line fix used by doctor for creating the key and secret once. */
export function createKeySecretFix(name: string): string {
	return `create the key once: boxd auth keys create openbot-clone --expires-in-secs=86400; boxd env set ${CLONE_SECRET_NAME} --secret --domains boxd.sh,*.boxd.sh --scope private; then run \`boxd-openbot enable-clone ${name}\` on your computer`;
}

export function enableCloneFix(name: string): string {
	return `run \`boxd-openbot enable-clone ${name}\` on your computer`;
}

/** Remote command that installs the CLI and copies the packaged skill as openbot. */
export function enableCloneInstallCommand(ref: string): string {
	const tarball = cloneTarballUrl(ref);
	const script = [
		"set -eu",
		"mkdir -p ~/.local",
		`npm install -g --prefix ~/.local --no-audit --no-fund "${tarball}"`,
		'pkg="$HOME/.local/lib/node_modules/boxd-openbot"',
		'mkdir -p "$HOME/.claude/skills/openbot-clone" "$HOME/.codex/skills/openbot-clone" "$HOME/.agents/skills/openbot-clone"',
		'install -m 644 "$pkg/skills/openbot-clone/SKILL.md" "$HOME/.claude/skills/openbot-clone/SKILL.md"',
		'install -m 644 "$pkg/skills/openbot-clone/SKILL.md" "$HOME/.codex/skills/openbot-clone/SKILL.md"',
		'install -m 644 "$pkg/skills/openbot-clone/SKILL.md" "$HOME/.agents/skills/openbot-clone/SKILL.md"',
	].join("; ");
	return `sudo -u openbot -H bash -lc '${script}'`;
}

export function printOneTimeSecretInstructions(
	out: (line: string) => void,
	name: string,
): void {
	out(
		`Secret ${CLONE_SECRET_NAME} was not found in this boxd account, so the OpenBot service drop-in was not written.`,
	);
	out("Create the boxd API key and secret once on your computer:");
	out("  boxd auth keys create openbot-clone --expires-in-secs=86400");
	out(
		`  boxd env set ${CLONE_SECRET_NAME} --secret --domains boxd.sh,*.boxd.sh --scope private`,
	);
	out("  (paste the key created above when boxd asks for the secret value)");
	out(`Then re-run: boxd-openbot enable-clone ${name}`);
	out(
		"The drop-in with the placeholder and boxd's egress CA is written automatically once the secret exists.",
	);
}

/** Print every enable-clone step without calling boxd. */
export function printEnableCloneDryRun(
	dry: (line: string) => void,
	name: string,
	ref: string = DEFAULT_CLONE_REF,
): void {
	dry(`boxd machine get ${name} --json`);
	dry(`boxd machine exec ${name} -- '${enableCloneInstallCommand(ref)}'`);
	dry(
		`# check the account secret ${CLONE_SECRET_NAME} exists with secrets.list(); if missing print the one-time key+secret commands and re-run enable-clone ${name}`,
	);
	dry(
		`boxd machine exec ${name} -- 'printf "%s" "\${OPENBOT_BOXD_API_KEY:-}"'    # read the secret placeholder from the exec env as user boxd (never printed; <placeholder>)`,
	);
	dry(
		`boxd machine exec ${name} -- 'sudo cat ${DROPIN_PATH} 2>/dev/null || true'    # rewrite only if the drop-in changed`,
	);
	dry(
		`# write ${DROPIN_PATH} (mode 600) with Environment=${CLONE_SECRET_NAME}=<placeholder> and Environment=NODE_EXTRA_CA_CERTS=${EGRESS_CA_PATH}`,
	);
	dry(
		`boxd machine exec ${name} -- 'sudo systemctl daemon-reload && sudo systemctl restart openbot'    # only if the drop-in changed; running chats are interrupted`,
	);
	dry(
		`# if the secret is missing: boxd auth keys create openbot-clone --expires-in-secs=86400; boxd env set ${CLONE_SECRET_NAME} --secret --domains boxd.sh,*.boxd.sh --scope private; then re-run boxd-openbot enable-clone ${name}`,
	);
}

export interface EnableCloneResult {
	ok: boolean;
	reason?:
		| "install-failed"
		| "missing-secret"
		| "missing-placeholder"
		| "dropin-failed"
		| "restart-failed";
}

/**
 * Apply the agent-clone setup to an existing machine: install the CLI and
 * skill for openbot, read the secret placeholder from the exec environment,
 * write the OpenBot service drop-in when needed, and restart OpenBot only
 * when the drop-in changed. Shared by `enable-clone` and `create --with-clone`.
 */
export async function enableCloneForMachine(
	ctx: CommandContext,
	api: BoxdApi,
	machine: MachineInfo,
	options: { ref?: string } = {},
): Promise<EnableCloneResult> {
	const { out, err } = ctx.output;
	const ref = options.ref ?? DEFAULT_CLONE_REF;
	const name = machine.name;
	let placeholder = "";

	const safe = (text: string): string => redact(text, placeholder);
	const emitFailureOutput = (result: ExecOutput): void => {
		const text = safe(`${result.stdout}${result.stderr}`).trim();
		if (!text) {
			return;
		}
		for (const line of text.split("\n")) {
			err(line);
		}
	};
	const fail = (message: string): number => {
		err(`boxd-openbot: ${safe(message)}`);
		return 1;
	};

	out("");
	out(
		`==> Installing boxd-openbot ${ref} and the openbot-clone skill for openbot on ${name}`,
	);
	let installResult: ExecOutput;
	try {
		installResult = await api.exec(machine.id, enableCloneInstallCommand(ref));
	} catch (error) {
		fail(
			`could not install boxd-openbot for openbot on ${name}: ${errorMessage(error)}`,
		);
		return { ok: false, reason: "install-failed" };
	}
	if (installResult.exitCode !== 0) {
		emitFailureOutput(installResult);
		fail(
			`installing boxd-openbot for openbot on ${name} failed (exit code ${installResult.exitCode})`,
		);
		return { ok: false, reason: "install-failed" };
	}
	out(
		"Installed boxd-openbot and copied skills/openbot-clone/SKILL.md to ~/.claude/skills, ~/.codex/skills and ~/.agents/skills for openbot.",
	);

	let secretExists: boolean | undefined;
	let secretError: string | undefined;
	try {
		const secrets = await api.listSecrets();
		secretExists = secrets.some((secret) => secret.name === CLONE_SECRET_NAME);
	} catch (error) {
		secretError = errorMessage(error);
	}
	if (secretExists === false) {
		printOneTimeSecretInstructions(out, name);
		return { ok: false, reason: "missing-secret" };
	}
	if (secretExists === undefined) {
		err(
			`boxd-openbot: warning: could not list boxd secrets to check ${CLONE_SECRET_NAME}: ${safe(secretError ?? "unknown error")}`,
		);
	}

	let placeholderResult: ExecOutput;
	try {
		placeholderResult = await api.exec(
			machine.id,
			`printf "%s" "\${OPENBOT_BOXD_API_KEY:-}"`,
		);
	} catch (error) {
		fail(
			`could not read the ${CLONE_SECRET_NAME} placeholder from ${name}: ${errorMessage(error)}`,
		);
		return { ok: false, reason: "missing-placeholder" };
	}
	const rawPlaceholder = placeholderResult.stdout.trim();
	if (
		placeholderResult.exitCode !== 0 ||
		rawPlaceholder === "" ||
		/\s/.test(rawPlaceholder)
	) {
		if (secretExists === true) {
			err(
				`boxd-openbot: the secret ${CLONE_SECRET_NAME} exists, but this machine's exec environment has no $${CLONE_SECRET_NAME} placeholder; skipped the OpenBot service drop-in.`,
			);
			err(
				`  boxd injects secret placeholders into exec as user boxd at exec time, so this is not because the machine was created before the secret: it should be there. Check that the secret's scope is private for this machine's org, that the machine is private (not shared), and that the secret is named ${CLONE_SECRET_NAME}; then re-run enable-clone ${name}.`,
			);
		} else {
			out(
				`Could not read a $${CLONE_SECRET_NAME} placeholder from this machine's exec environment, so the OpenBot service drop-in was not written.`,
			);
			printOneTimeSecretInstructions(out, name);
		}
		return { ok: false, reason: "missing-placeholder" };
	}
	placeholder = rawPlaceholder;

	const dropinContent = [
		"[Service]",
		`Environment=${CLONE_SECRET_NAME}=${placeholder}`,
		`Environment=NODE_EXTRA_CA_CERTS=${EGRESS_CA_PATH}`,
	].join("\n");

	let existing = "";
	try {
		const existingResult = await api.exec(
			machine.id,
			`sudo cat ${DROPIN_PATH} 2>/dev/null || true`,
		);
		existing = existingResult.stdout;
	} catch (error) {
		fail(`could not check ${DROPIN_PATH} on ${name}: ${errorMessage(error)}`);
		return { ok: false, reason: "dropin-failed" };
	}
	if (existing.replace(/\r\n/g, "\n").trim() === dropinContent.trim()) {
		out(
			`${DROPIN_PATH} is already up to date on ${name}; OpenBot was not restarted.`,
		);
		return { ok: true };
	}

	const writeScript = [
		"set -eu",
		"install -d -m 755 /etc/systemd/system/openbot.service.d",
		`cat > ${DROPIN_PATH}`,
		`chmod 600 ${DROPIN_PATH}`,
	].join("; ");
	try {
		const writeResult = await api.exec(
			machine.id,
			`sudo sh -c '${writeScript}'`,
			{ stdin: `${dropinContent}\n` },
		);
		if (writeResult.exitCode !== 0) {
			emitFailureOutput(writeResult);
			fail(
				`writing ${DROPIN_PATH} on ${name} failed (exit code ${writeResult.exitCode})`,
			);
			return { ok: false, reason: "dropin-failed" };
		}
	} catch (error) {
		fail(`could not write ${DROPIN_PATH} on ${name}: ${errorMessage(error)}`);
		return { ok: false, reason: "dropin-failed" };
	}

	let restartResult: ExecOutput;
	try {
		restartResult = await api.exec(
			machine.id,
			"sudo systemctl daemon-reload && sudo systemctl restart openbot",
		);
	} catch (error) {
		fail(`could not restart OpenBot on ${name}: ${errorMessage(error)}`);
		return { ok: false, reason: "restart-failed" };
	}
	if (restartResult.exitCode !== 0) {
		emitFailureOutput(restartResult);
		fail(
			`restarting OpenBot on ${name} failed (exit code ${restartResult.exitCode})`,
		);
		return { ok: false, reason: "restart-failed" };
	}

	out(
		`Wrote ${DROPIN_PATH} (mode 600) and restarted OpenBot on ${name}; running chats are interrupted.`,
	);
	return { ok: true };
}

export async function run(
	ctx: CommandContext,
	args: ParsedArgs,
): Promise<number> {
	const { out, err } = ctx.output;
	const dry = (line: string) => out(`[dry-run] ${line}`);
	const usageError = (message: string): number => {
		err(`boxd-openbot: ${message}`);
		err("usage: boxd-openbot enable-clone NAME [--version REF] [--dry-run]");
		return 2;
	};
	const fail = (message: string): number => {
		err(`boxd-openbot: ${message}`);
		return 1;
	};

	const name = args.positionals[0];
	if (name === undefined || name === "") {
		return usageError("enable-clone needs a machine name");
	}
	if (args.positionals.length > 1) {
		return usageError(
			`unexpected argument for enable-clone: ${args.positionals[1] ?? ""}`,
		);
	}
	if (!isValidMachineName(name)) {
		return fail(
			`invalid machine name '${name}' (use letters, digits, '.', '_' or '-', not starting with '-')`,
		);
	}

	const versionRaw = flagString(args, "version");
	if (versionRaw === "") {
		return fail("--version needs a reference (default: main)");
	}
	const ref = versionRaw ?? DEFAULT_CLONE_REF;
	if (!isValidCloneRef(ref)) {
		return fail(
			`invalid --version reference '${ref}' (use main, a tag, or a commit SHA)`,
		);
	}

	if (ctx.dryRun) {
		out(
			`[dry-run] # enable-clone will keep CLI and skill in sync (boxd-openbot ${CLI_VERSION})`,
		);
		printEnableCloneDryRun(dry, name, ref);
		return 0;
	}

	let api: BoxdApi;
	try {
		api = await ctx.boxd();
	} catch (error) {
		return fail(errorMessage(error));
	}
	let machine: MachineInfo;
	try {
		machine = await api.getMachine(name);
	} catch (error) {
		return fail(`could not get machine ${name}: ${errorMessage(error)}`);
	}

	const result = await enableCloneForMachine(ctx, api, machine, { ref });
	return result.ok ? 0 : 1;
}
