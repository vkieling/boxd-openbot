import { flagString, type ParsedArgs } from "../args.ts";
import {
	displayUrl,
	errorMessage,
	isValidMachineName,
	parseDuration,
} from "../openbot.ts";
import {
	type BoxdApi,
	type CommandContext,
	LABELS,
	type MachineInfo,
} from "../types.ts";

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
	const usage = "usage: boxd-openbot fork SRC NEW [--delete-after DUR]";
	const usageError = (message: string): number => {
		err(`boxd-openbot: ${message}`);
		err(usage);
		return 2;
	};

	const src = args.positionals[0];
	const newName = args.positionals[1];
	if (
		src === undefined ||
		newName === undefined ||
		src === "" ||
		newName === ""
	) {
		return usageError("fork needs a source and a new machine name");
	}
	if (args.positionals.length > 2) {
		return usageError(
			`unexpected argument for fork: ${args.positionals[2] ?? ""}`,
		);
	}
	for (const [value, what] of [
		[src, "source machine name"],
		[newName, "new machine name"],
	] as const) {
		if (!isValidMachineName(value)) {
			return fail(
				`invalid ${what} '${value}' (use letters, digits, '.', '_' or '-', not starting with '-')`,
			);
		}
	}

	const deleteAfterRaw = flagString(args, "delete-after");
	let deleteAfterSeconds: number | undefined;
	if (deleteAfterRaw !== undefined) {
		if (deleteAfterRaw === "") {
			return fail("--delete-after needs a duration (e.g. 2h, 7d)");
		}
		try {
			const parsed = parseDuration(deleteAfterRaw);
			if (typeof parsed !== "number") {
				return fail(
					"--delete-after for fork needs a duration (e.g. 2h, 7d), not a cron expression",
				);
			}
			deleteAfterSeconds = parsed;
		} catch (error) {
			return fail(errorMessage(error));
		}
	}

	const warnIdentity = (): void => {
		err(
			`boxd-openbot: warning: a fork copies the machine's memory and disk, including the OpenBot server's sign-in and data. ${src} and ${newName} share the same OpenBot server identity (both are signed in as the same server).`,
		);
		err(
			`boxd-openbot: warning: prefer forking a server that is not signed in yet, or run \`sudo openbot logout\` in the fork (ssh ${newName}.boxd) before signing in separately. OpenBot refuses a claim on a server that is signed in already.`,
		);
	};

	if (ctx.dryRun) {
		dry(`boxd machine get ${src} --json`);
		const labelArgs = `--label app=${LABELS.app} --label created-by=${LABELS["created-by"]}`;
		const deleteArg =
			deleteAfterRaw !== undefined ? ` --delete-after '${deleteAfterRaw}'` : "";
		dry(`boxd machine fork ${src} ${newName} ${labelArgs}${deleteArg} --json`);
		warnIdentity();
		return 0;
	}

	let api: BoxdApi;
	try {
		api = await ctx.boxd();
	} catch (error) {
		return fail(errorMessage(error));
	}

	let source: MachineInfo;
	try {
		source = await api.getMachine(src);
	} catch (error) {
		return fail(`could not get machine ${src}: ${errorMessage(error)}`);
	}

	let forked: MachineInfo;
	try {
		forked = await api.forkMachine(source.id, {
			name: newName,
			labels: { ...LABELS },
			...(deleteAfterSeconds !== undefined ? { deleteAfterSeconds } : {}),
		});
	} catch (error) {
		return fail(`could not fork ${src} to ${newName}: ${errorMessage(error)}`);
	}

	warnIdentity();
	out("");
	out(
		`Machine ${newName} was forked from ${src}${forked?.url ? ` at ${displayUrl(forked.url)}` : ""}.`,
	);
	out("");
	out("Useful commands:");
	out(`  boxd-openbot status ${newName}`);
	out(`  boxd-openbot logs ${newName}`);
	out(`  boxd-openbot destroy ${newName}`);
	return 0;
}
