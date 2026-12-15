// Shared contracts. src/boxd.ts implements BoxdApi on @boxd-sh/sdk;
// test/fake.ts implements it in memory; src/commands/* only use BoxdApi.
export const SIZES = {
    "1x4": { vcpu: 1, memory: "4G" },
    "2x8": { vcpu: 2, memory: "8G" },
    "4x16": { vcpu: 4, memory: "16G" },
    "8x32": { vcpu: 8, memory: "32G" },
};
/** Labels every machine this tool creates carries. */
export const LABELS = { app: "openbot", "created-by": "boxd-openbot" };
export const OPENBOT_INSTALL_URL = "https://raw.githubusercontent.com/nightly-labs/openbot/main/scripts/install-server.sh";
//# sourceMappingURL=types.js.map