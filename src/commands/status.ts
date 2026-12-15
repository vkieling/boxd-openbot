import { flagBool, type ParsedArgs } from "../args.ts";
import {
	displayUrl,
	errorMessage,
	formatDeleteAfter,
	isValidMachineName,
	machineSize,
	machineToJson,
	OPENBOT_STATUS_COMMAND,
	parseStatus,
} from "../openbot.ts";
import type { BoxdApi, CommandContext, MachineInfo } from "../types.ts";

export async function run(
	ctx: CommandContext,
	args: ParsedArgs,
): Promise<number> {
	const { out, err } = ctx.output;
	const dry = (line: string) => out(`[dry-run] ${line}`);
	const fail = (message: string): number => {
		err(`boxd-openbot: ${message}`);
		return 1;
	};
	const usage = "usage: boxd-openbot status NAME";
	const asJson = ctx.json || flagBool(args, "json");

	const name = args.positionals[0];
	if (name === undefined || name === "") {
		err(
			"boxd-openbot: status needs a machine name (try 'boxd-openbot status --help')",
		);
		err(usage);
		return 2;
	}
	if (args.positionals.length > 1) {
		err(
			`boxd-openbot: unexpected argument for status: ${args.positionals[1] ?? ""}`,
		);
		err(usage);
		return 2;
	}
	if (!isValidMachineName(name)) {
		return fail(
			`invalid machine name '${name}' (use letters, digits, '.', '_' or '-', not starting with '-')`,
		);
	}

	if (ctx.dryRun) {
		dry(`boxd machine get ${name} --json`);
		dry(`boxd machine exec ${name} -- '${OPENBOT_STATUS_COMMAND}'`);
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

	let statusOut = "";
	let statusError: string | undefined;
	try {
		const result = await api.exec(machine.id, OPENBOT_STATUS_COMMAND);
		if (result.exitCode !== 0) {
			statusError = `exit code ${result.exitCode}`;
		} else {
			statusOut = result.stdout;
		}
	} catch (error) {
		statusError = errorMessage(error);
	}

	if (asJson) {
		const parsed = parseStatus(statusOut);
		if (statusError !== undefined) {
			out(
				JSON.stringify({
					...machineToJson(machine),
					openbot: null,
					openbotError: `'sudo openbot status' failed on ${name} (is OpenBot installed? is the machine running? try: boxd-openbot logs ${name})`,
				}),
			);
			return fail(
				`'sudo openbot status' failed on ${name} (is OpenBot installed? is the machine running? try: boxd-openbot logs ${name})`,
			);
		}
		out(
			JSON.stringify({
				...machineToJson(machine),
				openbot: parsed,
			}),
		);
		return 0;
	}

	out(`Machine:  ${machine.name || name}`);
	out(`ID:       ${machine.id}`);
	out(`Status:   ${machine.status}`);
	out(`Size:     ${machineSize(machine)}`);
	out(`URL:      ${displayUrl(machine.url)}`);
	out(`SSH:      ${machine.sshAlias || "-"}`);
	out(`Delete:   ${formatDeleteAfter(machine)}`);
	out(`Source:   ${machine.source ?? "-"}`);
	out("");
	out(`--- ${OPENBOT_STATUS_COMMAND} ---`);
	if (statusError !== undefined) {
		return fail(
			`'sudo openbot status' failed on ${name} (is OpenBot installed? is the machine running? try: boxd-openbot logs ${name})`,
		);
	}
	if (statusOut) {
		for (const line of statusOut.replace(/\n+$/, "").split("\n")) {
			out(line);
		}
	}
	return 0;
}
