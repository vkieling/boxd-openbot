import { type Machine, type MachineCreateParams as SdkCreateMachineParams } from "@boxd-sh/sdk";
import { type BoxdApi, type CreateMachineParams, type MachineInfo } from "./types.ts";
export interface CreateBoxdApiOptions {
    apiKey?: string;
    token?: string;
    baseURL?: string;
    region?: string;
}
/** Thrown when a machine id or name does not resolve. Recognised by isNotFound. */
export declare class MachineNotFoundError extends Error {
    readonly machine: string;
    constructor(machine: string, cause?: unknown);
}
/** Build the not-found error callers see for machines (used by the fake too). */
export declare function notFound(machine: string, cause?: unknown): MachineNotFoundError;
export declare function isNotFound(err: unknown): boolean;
/** Pure mapping from our create parameters to the SDK's machines.create params. */
export declare function createParams(p: CreateMachineParams): SdkCreateMachineParams;
/** Map the SDK Machine model onto our shared MachineInfo contract. */
export declare function toMachineInfo(m: Machine): MachineInfo;
export declare function createBoxdApi(opts?: CreateBoxdApiOptions): BoxdApi;
