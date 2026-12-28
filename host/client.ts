// What the screens ask of the app they stand in.
export {
  openExternalUrl, // Opens a web address in the browser of the device.
  useActionHandler, // Runs a function when the key of an action is pressed. It may answer `{ handled: false }` to pass the key on.
  useActionScope, // Says that a part of the screen is active, for the keys that count only there.
  useAgent, // One conversation: its workspace and its folder.
  useComposers, // The message boxes of a workspace, to put a file into one.
  useHosts, // The PCs the app knows: id, name, and whether each is reached.
  usePaseo, // The app itself: its workspaces, projects and conversations.
  useRpc, // Gives the function that sends a question of host/contract.ts to the PC, and answers what its schema lets through.
  useSettings, // The values of a set of settings, and how to save them.
  useSubscription, // Goes on calling a function with what the PC tells, while the screen is there.
  useTabState, // What a tab remembers: like useState, but still there after the app was closed.
  useWorkspace, // One workspace: its folder and project.
  useWorkspaceLayout, // The tabs of a workspace: reads, opens, closes and moves them.
} from "@getpaseo/plugin/client";
export type { AgentRef, PluginClientContext, PluginComposerPillItemProps, PluginHostSummary, PluginPopoverProps, PluginScreenProps, PluginSidebarItemProps, PluginSidebarViewProps, PluginSurfaceProps, PluginTab, PluginTimelineItemProps,
  PluginWorkspaceLayout, PluginWorkspaceLayoutState, PluginWorkspacePanelProps, ProjectRef, WorkspaceRef } from "@getpaseo/plugin/client";
// Paseo's own tabs, by their names in its public documents (public-docs/reference/plugins.md).
const FILE_PANEL = "paseo/file", FILES_PANEL = "paseo/files", CHANGES = "paseo/changes", DIFF = "paseo/diff", SUBAGENT = "paseo/subagent";
export {
  FILE_PANEL, // The name of the tab in which the app itself shows a file.
  FILES_PANEL, // The name of its tab with a tree of files.
  CHANGES, // The name of its tab with a list of what has changed.
  DIFF, // The name of its tab with what has changed, line by line.
  SUBAGENT, // The name of its tab with what an AI runs inside of a conversation.
};
/** What the program of an AI runs inside of a conversation by itself, as Paseo tells of it. */
export type Subagent = Awaited<ReturnType<ReturnType<ReturnType<typeof import("@getpaseo/plugin/client").getPaseoClient>["agents"]["ref"]>["providerSubagents"]["list"]>>["subagents"][number];
/** To see what a Paseo has not. */
export * as all from "@getpaseo/plugin/client";
