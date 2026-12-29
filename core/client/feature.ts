import type { PluginTheme } from "../../host/contract";
import type { PluginClientContext, PluginSidebarViewProps } from "../../host/client";
import type { ComponentType } from "react";
import type { FileAction } from "../../kit/file-actions";
import type { FolderTab } from "../../kit/files/menu";
import type { PageProps } from "../../kit/pages";
import type { FarScreen } from "../../kit/pcs";
import type { FileViewer } from "../../kit/viewer/registry";
import type { Note } from "../shared/features";

/** `leave` goes back to Paseo's own list. */
export type SidebarViewProps = PluginSidebarViewProps & { leave(): Promise<void> };

/** What one feature adds to the app. Its folder and its line in features/client.ts are all that there is of it. */
export interface ClientFeature {
  /** One that can be turned off has this name in features/switches.ts, and a `toggle`. */
  id: string;
  /** How the settings screen speaks of it. */
  toggle?: {
    label: string; hint: string;
    /** More words that find the settings. */
    words?: string[];
    /** Stands under its switch, once the PC has said how it is. */
    Below?: ComponentType<{ theme: PluginTheme; compact: boolean; note: Note; onSaved(): void }>;
    /** Its own settings. */
    Settings?: ComponentType;
  };
  /** A page of the plugin, with its button in the left sidebar. */
  page?: { title: string; icon: string; Screen: ComponentType<PageProps>;
    /** Stands at the end of the button. `active`: the page is open, and that of this very PC. */
    Badge?: ComponentType<{ host: string; active: boolean; theme: PluginTheme }>;
    /** It is good for all PCs: the button stays while any of them has it, whichever is chosen in the sidebar. */
    anywhere?: boolean };
  /** The panel that each workspace starts with beside the chat. The first feature that has one is in front. */
  tab?: string;
  /** Has that panel offered in the menu of a folder, which it is then given as `path`. */
  folderTab?: Omit<FolderTab, "panelId">;
  /** Stands in the left sidebar in place of Paseo's list of workspaces. Each device gets it once by itself, and then has what the user chose. */
  sidebarView?: { title: string; description: string; Component: ComponentType<SidebarViewProps> };
  /** What opens files of these kinds. */
  viewers?: FileViewer[];
  /** What it can do with files, wherever they are shown. */
  fileActions?: FileAction[];
  /** That it shows the screen of a PC from afar. */
  farScreen?: FarScreen;
  /** Everything else Paseo lets it add. What it gives back ends what goes on by itself. */
  register?(client: PluginClientContext): void | (() => void);
}
