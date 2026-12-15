// Shared test helpers: a capturing CommandContext and a parser shortcut.

import { type ParsedArgs, parseArgs } from "../src/args.ts";
import { waitDeps } from "../src/openbot.ts";
import type { BoxdApi, CommandContext } from "../src/types.ts";
import type { FakeBoxd } from "./fake.ts";

export interface TestContext extends CommandContext {
	readonly out: string[];
	readonly err: string[];
	readonly confirmCalls: string[];
	boxdCalls: number;
}

export interface TestContextOptions {
	fake?: FakeBoxd;
	env?: Record<string, string | undefined>;
	files?: Record<string, string>;
	interactive?: boolean;
	confirmResult?: boolean;
	dryRun?: boolean;
	json?: boolean;
	onConfirm?: (question: string) => boolean | Promise<boolean>;
}

export function makeContext(options: TestContextOptions = {}): TestContext {
	const out: string[] = [];
	const err: string[] = [];
	const confirmCalls: string[] = [];
	const files = options.files ?? {};
	const context: TestContext = {
		out,
		err,
		confirmCalls,
		boxdCalls: 0,
		async boxd(): Promise<BoxdApi> {
			context.boxdCalls += 1;
			if (options.fake === undefined) {
				throw new Error("test did not provide a FakeBoxd");
			}
			return options.fake;
		},
		output: {
			out(line: string) {
				out.push(line);
			},
			err(line: string) {
				err.push(line);
			},
		},
		dryRun: options.dryRun ?? false,
		json: options.json ?? false,
		env: options.env ?? {},
		async readFile(path: string): Promise<string> {
			const content = files[path];
			if (content === undefined) {
				const error = new Error(
					`ENOENT: no such file or directory, open '${path}'`,
				) as Error & {
					code?: string;
				};
				error.code = "ENOENT";
				throw error;
			}
			return content;
		},
		interactive: options.interactive ?? false,
		async confirm(question: string): Promise<boolean> {
			confirmCalls.push(question);
			if (options.onConfirm) {
				return options.onConfirm(question);
			}
			return options.confirmResult ?? true;
		},
	};
	return context;
}

export function parsed(command: string, ...argv: string[]): ParsedArgs {
	const result = parseArgs([command, ...argv]);
	if (result.kind !== "run") {
		throw new Error(
			`expected parseArgs to return run, got ${result.kind}: ${JSON.stringify(result)}`,
		);
	}
	return result.args;
}

export function methodNames(fake: FakeBoxd): string[] {
	return fake.calls.map((call) => call.method);
}

export function allOutput(ctx: TestContext): string[] {
	return [...ctx.out, ...ctx.err];
}

/** Make waitUntilReadyForClaim polling instant for command tests. */
export async function withFastPolling<T>(fn: () => Promise<T>): Promise<T> {
	const original = waitDeps.sleep;
	waitDeps.sleep = async () => {};
	try {
		return await fn();
	} finally {
		waitDeps.sleep = original;
	}
}
