import { flagString, type ParsedArgs } from "../args.ts";
import { errorMessage, isValidMachineName } from "../openbot.ts";
import type {
	BoxdApi,
	CommandContext,
	ExecOutput,
	MachineInfo,
} from "../types.ts";

const DEFAULT_LOG_LINES = 100;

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
	const usage = "usage: boxd-openbot logs NAME [-n N]";
	const usageError = (message: string): number => {
		err(`boxd-openbot: ${message}`);
		err(usage);
		return 2;
	};

	const name = args.positionals[0];
	if (name === undefined || name === "") {
		return usageError("logs needs a machine name");
	}
	if (args.positionals.length > 1) {
		return usageError(
			`unexpected argument for logs: ${args.positionals[1] ?? ""}`,
		);
	}
	if (!isValidMachineName(name)) {
		return fail(
			`invalid machine name '${name}' (use letters, digits, '.', '_' or '-', not starting with '-')`,
		);
	}

	const linesRaw = flagString(args, "n") ?? String(DEFAULT_LOG_LINES);
	if (!/^\d+$/.test(linesRaw)) {
		return usageError(`-n needs a positive integer, got '${linesRaw}'`);
	}
	const lines = Number(linesRaw);
	if (!Number.isSafeInteger(lines) || lines < 1 || lines > 100000) {
		return usageError("-n must be between 1 and 100000");
	}

	const remote = `sudo journalctl -u openbot.service -n ${lines} --no-pager`;

	if (ctx.dryRun) {
		dry(`boxd machine exec ${name} -- '${remote}'`);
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

	let result: ExecOutput;
	try {
		result = await api.exec(machine.id, remote);
	} catch (error) {
		return fail(`could not read logs from ${name}: ${errorMessage(error)}`);
	}

	if (result.stdout) {
		for (const line of result.stdout.replace(/\n+$/, "").split("\n")) {
			out(line);
		}
	}
	if (result.stderr) {
		for (const line of result.stderr.replace(/\n+$/, "").split("\n")) {
			err(line);
		}
	}
	return result.exitCode === 0 ? 0 : 1;
}
