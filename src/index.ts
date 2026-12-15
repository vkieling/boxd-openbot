// Library entry point for boxd-openbot.

export * from "./args.ts";
export { createBoxdApi, isNotFound } from "./boxd.ts";
export { run as bake, run as runBake } from "./commands/bake.ts";
export { run as create, run as runCreate } from "./commands/create.ts";
export { run as destroy, run as runDestroy } from "./commands/destroy.ts";
export { run as doctor, run as runDoctor } from "./commands/doctor.ts";
export {
	run as enableClone,
	run as runEnableClone,
} from "./commands/enable-clone.ts";
export { run as fork, run as runFork } from "./commands/fork.ts";
export { run as list, run as runList } from "./commands/list.ts";
export { run as logs, run as runLogs } from "./commands/logs.ts";
export {
	run as runSignin,
	run as signin,
	signInWithClaim,
} from "./commands/signin.ts";
export { run as runStatus, run as status } from "./commands/status.ts";
export * from "./openbot.ts";
export * from "./types.ts";

import { run as runBake } from "./commands/bake.ts";
import { run as runCreate } from "./commands/create.ts";
import { run as runDestroy } from "./commands/destroy.ts";
import { run as runDoctor } from "./commands/doctor.ts";
import { run as runEnableClone } from "./commands/enable-clone.ts";
import { run as runFork } from "./commands/fork.ts";
import { run as runList } from "./commands/list.ts";
import { run as runLogs } from "./commands/logs.ts";
import { run as runSignin } from "./commands/signin.ts";
import { run as runStatus } from "./commands/status.ts";

export const commands = {
	create: runCreate,
	fork: runFork,
	signin: runSignin,
	"enable-clone": runEnableClone,
	doctor: runDoctor,
	bake: runBake,
	status: runStatus,
	list: runList,
	logs: runLogs,
	destroy: runDestroy,
};
