// The parts of the app that screens are made of, beside those of React Native and kit/.
export {
  copyText, // Puts text on the clipboard of the device.
  FlatList, // React Native's own, made to scroll well in the app's windows. That of React Native will do.
  HtmlFrame, // A web page of ours, shut off from the net and the app. `html`, `onMessage`, and `postMessage` by its ref. For kit/page.tsx alone.
  Icon, // A picture of Lucide by its name.
  Markdown, // Text with headings, lists and links.
  ProjectIcon, // Paseo's picture of a project, or its first letter on a color.
  ComposerPill, // A pill over the message box.
  Modal, // A window with a title: from below on a phone, in the middle on a PC. `Modal.Content` is what it holds.
  ScrollView, // As FlatList.
  SettingsAction, SettingsCard, SettingsInput, SettingsSection, SettingsSwitch, // The lines of a settings screen.
  Shortcut, // Shows the key of an action.
  SidebarRow, // A button of the left sidebar.
  TextInput, // As FlatList.
  useToast, // Shows a line for a moment: `show` and `error`.
} from "@getpaseo/plugin/client/ui";
export type { HtmlFrameHandle, HtmlFrameProps } from "@getpaseo/plugin/client/ui";
