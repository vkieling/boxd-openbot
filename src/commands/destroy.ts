import { flagBool, type ParsedArgs } from "../args.ts";
import { errorMessage, isValidMachineName } from "../openbot.ts";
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
	const usage = "usage: boxd-openbot destroy NAME [-y]";
	const usageError = (message: string): number => {
		err(`boxd-openbot: ${message}`);
		err(usage);
		return 2;
	};

	const name = args.positionals[0];
	if (name === undefined || name === "") {
		return usageError("destroy needs a machine name");
	}
	if (args.positionals.length > 1) {
		return usageError(
			`unexpected argument for destroy: ${args.positionals[1] ?? ""}`,
		);
	}
	if (!isValidMachineName(name)) {
		return fail(
			`invalid machine name '${name}' (use letters, digits, '.', '_' or '-', not starting with '-')`,
		);
	}

	const assumeYes = flagBool(args, "yes") || flagBool(args, "y");

	if (ctx.dryRun) {
		dry(`boxd machine remove ${name} -y --json`);
		return 0;
	}

	if (!assumeYes) {
		if (!ctx.interactive) {
			return fail(
				`refusing to destroy ${name} without -y (stdin is not a terminal)`,
			);
		}
		const confirmed = await ctx.confirm(
			`Destroy machine ${name} and everything on it? This cannot be undone. [y/N] `,
		);
		if (!confirmed) {
			out("Aborted.");
			return 0;
		}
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
		return fail(`failed to remove ${name}: ${errorMessage(error)}`);
	}

	out(`\n==> Destroying ${name}`);
	try {
		await api.deleteMachine(machine.id);
	} catch (error) {
		return fail(`failed to remove ${name}: ${errorMessage(error)}`);
	}
	out(`Machine ${name} destroyed.`);
	return 0;
}
