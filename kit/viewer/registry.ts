import type { MenuItem } from "../design/menu-state";
import type { PluginWorkspacePanelProps } from "../../host/client";
import type { ComponentType, ReactNode, Ref } from "react";
import { z } from "zod";
import type { CadTimeline } from "./timeline";
import { t } from "../../core/shared/words";

export const fileParams = z.object({ path: z.string(), folderTab: z.string().optional(), /** The chat the user came from. */ chat: z.string().optional(), sort: z.string().optional() });
export type FileParams = z.infer<typeof fileParams>;
export type FileTool = { icon: string; label: string; run(): void };
/** Lines of a menu for what a viewer can do. */
export const toolLines = (tools: FileTool[]) => tools.map(({ run, ...tool }): MenuItem => ({ ...tool, id: tool.label, onSelect: run }));
/** What keeps a file from being worked with, in a few words, and why. */
export type FileNote = { text: string; detail: string };
export type PanelProps = PluginWorkspacePanelProps<FileParams> & { backRef?: Ref<() => boolean>;
  /** Tells that the viewer moved on to another file. */
  moved?(path: string): void;
  /** Stands below the name in a phone's header. */
  onNote?(note: FileNote | null): void;
  /** Closes it, as going back does. */
  leave?(): void;
  /** Only the file is to be seen, without the header of the phone. */
  onBare?(bare: boolean): void;
  /** How far down the user is in it: the header of a phone goes out of the way, and comes back. */
  onDown?(y: number): void;
  /** What the viewer adds to the menu of a phone's header. */
  toolsRef?: Ref<FileTool[]> };
export type ViewerExtras = { preview?: ReactNode; timeline?: CadTimeline; onBom?(name: string): void; onCancel?(): void };
export type FileViewer = {
  id: string;
  title: string;
  icon: string;
  /** For a Windows PC. On others these files are left to Paseo. */
  windowsOnly?: boolean;
  /** It leads on to the next file, and is told the order of the folder it was opened from. */
  followSort?: boolean;
  /** Stands in the menu of the file on a Windows PC as well, in these words. */
  menuLabel?: string;
  extensions: readonly string[];
  Component: ComponentType<PanelProps & ViewerExtras>;
};

// One registration serves workspace tabs and the pages that show files of their own.
const byExtension = new Map<string, FileViewer>();
export function addViewers(viewers: FileViewer[]) {
  for (const viewer of viewers) for (const extension of viewer.extensions) {
    const known = byExtension.get(extension.toLowerCase());
    if (known) throw new Error(t("{0}: overlapping viewers {1} and {2}", extension, known.id, viewer.id));
    byExtension.set(extension.toLowerCase(), viewer);
  }
}
export const viewerFor = (extension: string) => byExtension.get(extension.toLowerCase());
export const allViewers = () => [...new Set(byExtension.values())];
