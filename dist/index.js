// Library entry point for boxd-openbot.
export * from "./args.js";
export { createBoxdApi, isNotFound } from "./boxd.js";
export { run as bake, run as runBake } from "./commands/bake.js";
export { run as create, run as runCreate } from "./commands/create.js";
export { run as destroy, run as runDestroy } from "./commands/destroy.js";
export { run as doctor, run as runDoctor } from "./commands/doctor.js";
export { run as enableClone, run as runEnableClone, } from "./commands/enable-clone.js";
export { run as fork, run as runFork } from "./commands/fork.js";
export { run as list, run as runList } from "./commands/list.js";
export { run as logs, run as runLogs } from "./commands/logs.js";
export { run as runSignin, run as signin, signInWithClaim, } from "./commands/signin.js";
export { run as runStatus, run as status } from "./commands/status.js";
export * from "./openbot.js";
export * from "./types.js";
import { run as runBake } from "./commands/bake.js";
import { run as runCreate } from "./commands/create.js";
import { run as runDestroy } from "./commands/destroy.js";
import { run as runDoctor } from "./commands/doctor.js";
import { run as runEnableClone } from "./commands/enable-clone.js";
import { run as runFork } from "./commands/fork.js";
import { run as runList } from "./commands/list.js";
import { run as runLogs } from "./commands/logs.js";
import { run as runSignin } from "./commands/signin.js";
import { run as runStatus } from "./commands/status.js";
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
//# sourceMappingURL=index.js.map