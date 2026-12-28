// What stands for Paseo on both sides, the app and the PC. Paseo is imported in this folder and nowhere else: where a feature is to live in another
// app, this folder is what is written anew for it.
export {
  defineRpc, // One question to the PC: its name, and with zod what goes there and what comes back. Gives it back as it is.
  defineSettings, // A set of settings: where it is kept (the PC or the device), its version, and with zod its values. Gives it back as it is.
  defineSubscription, // What the PC goes on telling until it is told to stop. Gives it back as it is.
} from "@getpaseo/plugin";
export type { PluginAgentSnapshot, PluginProjectSnapshot, PluginRpcContract, PluginSubscriptionContract, PluginTheme, PluginWorkspaceSnapshot, RpcInput, RpcOutput, SubscriptionInput, WorkspaceIndicator } from "@getpaseo/plugin";
