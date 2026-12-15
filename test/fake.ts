// In-memory BoxdApi for unit tests. Records calls, never stores exec stdin.

import { notFound } from "../src/boxd.ts";
import {
	type BoxdApi,
	type CreateMachineParams,
	type ExecOptions,
	type ExecOutput,
	type ForkMachineParams,
	type MachineInfo,
	type MachineLimitInfo,
	type SecretInfo,
	SIZES,
} from "../src/types.ts";

type FakeSecret = SecretInfo | string;

export interface Call {
	method: string;
	args: unknown[];
}

export interface ArtifactRecord {
	machineId: string;
	name: string;
}

function copyMachine(m: MachineInfo): MachineInfo {
	return { ...m, labels: { ...m.labels } };
}

function sizeMemoryBytes(memory: string): number {
	return Number.parseInt(memory, 10) * 1024 ** 3;
}

export class FakeBoxd implements BoxdApi {
	readonly machines = new Map<string, MachineInfo>();
	readonly egressAllow = new Map<string, string[]>();
	readonly secrets: FakeSecret[] = [];
	machineLimit: MachineLimitInfo | null = null;
	readonly calls: Call[] = [];
	readonly checkpoints: ArtifactRecord[] = [];
	readonly snapshots: ArtifactRecord[] = [];
	onExec?: (
		id: string,
		command: string,
		stdin?: string,
	) => ExecOutput | Promise<ExecOutput>;
	closed = false;

	private nextId = 1;
	private failures = new Map<string, { err: unknown }[]>();

	/** Make the next call to `method` reject with `err` (once). */
	failNext(method: string, err: unknown): void {
		const queue = this.failures.get(method) ?? [];
		queue.push({ err });
		this.failures.set(method, queue);
	}

	private record(method: string, args: unknown[]): void {
		this.calls.push({ method, args });
		const queue = this.failures.get(method);
		if (queue && queue.length > 0) {
			const next = queue.shift();
			if (next !== undefined) throw next.err;
		}
	}

	private newId(): string {
		return `vm-${this.nextId++}`;
	}

	private resolve(idOrName: string): MachineInfo {
		const byId = this.machines.get(idOrName);
		if (byId) return byId;
		for (const machine of this.machines.values()) {
			if (machine.name === idOrName) return machine;
		}
		throw notFound(idOrName);
	}

	async createMachine(params: CreateMachineParams): Promise<MachineInfo> {
		this.record("createMachine", [params]);
		const size =
			params.fromSnapshot === undefined && params.size !== undefined
				? SIZES[params.size]
				: undefined;
		const id = this.newId();
		const machine: MachineInfo = {
			id,
			name: params.name,
			status: "starting",
			region: null,
			vcpu: size ? size.vcpu : null,
			memoryBytes: size ? sizeMemoryBytes(size.memory) : null,
			labels: { ...params.labels },
			url: `https://${params.name}.boxd.sh`,
			sshAlias: `${params.name}.boxd`,
			deleteAt:
				params.deleteAfterSeconds !== undefined
					? new Date(Date.now() + params.deleteAfterSeconds * 1000)
					: null,
			source:
				params.fromSnapshot !== undefined
					? `snapshot/${params.fromSnapshot}`
					: "standalone",
		};
		this.machines.set(id, machine);
		this.egressAllow.set(id, []);
		return copyMachine(machine);
	}

	async waitUntilReady(id: string, timeoutMs: number): Promise<MachineInfo> {
		this.record("waitUntilReady", [id, timeoutMs]);
		const machine = this.resolve(id);
		machine.status = "running";
		return copyMachine(machine);
	}

	async getMachine(idOrName: string): Promise<MachineInfo> {
		this.record("getMachine", [idOrName]);
		return copyMachine(this.resolve(idOrName));
	}

	async listMachines(labels: Record<string, string>): Promise<MachineInfo[]> {
		this.record("listMachines", [labels]);
		const entries = Object.entries(labels);
		const result: MachineInfo[] = [];
		for (const machine of this.machines.values()) {
			const matches = entries.every(
				([key, value]) => machine.labels[key] === value,
			);
			if (matches) result.push(copyMachine(machine));
		}
		return result;
	}

	async deleteMachine(id: string): Promise<void> {
		this.record("deleteMachine", [id]);
		const machine = this.resolve(id);
		this.machines.delete(machine.id);
		this.egressAllow.delete(machine.id);
	}

	async forkMachine(
		id: string,
		params: ForkMachineParams,
	): Promise<MachineInfo> {
		this.record("forkMachine", [id, params]);
		const source = this.resolve(id);
		const newId = this.newId();
		const fork: MachineInfo = {
			id: newId,
			name: params.name,
			status: "starting",
			region: source.region,
			vcpu: source.vcpu,
			memoryBytes: source.memoryBytes,
			labels: { ...source.labels, ...params.labels },
			url: `https://${params.name}.boxd.sh`,
			sshAlias: `${params.name}.boxd`,
			deleteAt:
				params.deleteAfterSeconds !== undefined
					? new Date(Date.now() + params.deleteAfterSeconds * 1000)
					: null,
			source: `fork/${source.name}`,
		};
		this.machines.set(newId, fork);
		this.egressAllow.set(newId, [...(this.egressAllow.get(source.id) ?? [])]);
		return copyMachine(fork);
	}

	async exec(
		id: string,
		command: string,
		opts: ExecOptions = {},
	): Promise<ExecOutput> {
		const meta: Record<string, unknown> = {};
		if (opts.timeoutMs !== undefined) meta.timeoutMs = opts.timeoutMs;
		if (opts.stdin !== undefined) meta.stdinLength = opts.stdin.length;
		this.record("exec", [id, command, meta]);
		const machine = this.resolve(id);
		let output: ExecOutput;
		if (this.onExec) {
			output =
				opts.stdin !== undefined
					? await this.onExec(machine.id, command, opts.stdin)
					: await this.onExec(machine.id, command);
		} else {
			output = { stdout: "", stderr: "", exitCode: 0 };
		}
		return {
			stdout: output.stdout,
			stderr: output.stderr,
			exitCode: output.exitCode,
		};
	}

	async createCheckpoint(id: string, name: string): Promise<void> {
		this.record("createCheckpoint", [id, name]);
		const machine = this.resolve(id);
		this.checkpoints.push({ machineId: machine.id, name });
	}

	async createSnapshot(machineId: string, name: string): Promise<void> {
		this.record("createSnapshot", [machineId, name]);
		const machine = this.resolve(machineId);
		this.snapshots.push({ machineId: machine.id, name });
	}

	async setIdleTimeouts(
		id: string,
		t: { suspendSeconds: number; hibernateSeconds: number },
	): Promise<void> {
		this.record("setIdleTimeouts", [id, t]);
		this.resolve(id);
	}

	async getEgressAllow(id: string): Promise<string[]> {
		this.record("getEgressAllow", [id]);
		const machine = this.resolve(id);
		return [...(this.egressAllow.get(machine.id) ?? [])];
	}

	async setEgressAllow(id: string, entries: string[]): Promise<string[]> {
		this.record("setEgressAllow", [id, entries]);
		const machine = this.resolve(id);
		const next = [...entries];
		this.egressAllow.set(machine.id, next);
		return [...next];
	}

	async listSecrets(): Promise<SecretInfo[]> {
		this.record("listSecrets", []);
		return this.secrets.map((secret) => {
			if (typeof secret === "string") {
				return { name: secret };
			}
			return {
				...secret,
				...(secret.domains !== undefined
					? { domains: [...secret.domains] }
					: {}),
				...(secret.replaceIn !== undefined
					? { replaceIn: [...secret.replaceIn] }
					: {}),
			};
		});
	}

	async getMachineLimit(): Promise<MachineLimitInfo> {
		this.record("getMachineLimit", []);
		if (this.machineLimit === null) {
			throw new Error("machine limit is not available");
		}
		return { ...this.machineLimit };
	}

	async close(): Promise<void> {
		this.record("close", []);
		this.closed = true;
	}
}
