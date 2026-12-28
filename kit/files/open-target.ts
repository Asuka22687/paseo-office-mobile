import { readAppStorage } from "../web";

// Paseo keeps these in the app's own storage; the plugin API does not expose them. If a Paseo
// update renames them, the editor is VS Code or its entry is hidden.
const PREFERRED_EDITOR_KEY = "@paseo:preferred-editor";
const HOST_REGISTRY_KEY = "@paseo:daemon-registry";

/** Names, and the URL schemes that open folders on an SSH host through the editor's own Remote-SSH. */
const EDITORS = new Map([
  ["vscode", ["VS Code", "vscode"]], ["vscode-insiders", ["VS Code Insiders", "vscode-insiders"]], ["vscodium", ["VSCodium", "vscodium"]],
  ["cursor", ["Cursor", "cursor"]], ["zed", ["Zed", "zed"]], ["antigravity", ["Antigravity", "antigravity-ide"]],
]);

type HostAccess = { kind: "local" } | { kind: "ssh"; host: string } | { kind: "none" };
type Stored = { serverId?: unknown; connections?: { type?: unknown; host?: unknown; endpoint?: unknown }[] } | null;

/** How this app reaches the daemon: on this computer, over SSH, or neither (no editor opening). */
export function readHostAccess(serverId: string): HostAccess {
  let hosts: unknown;
  try { hosts = JSON.parse(readAppStorage(HOST_REGISTRY_KEY) ?? ""); } catch { /* Not there, as on phones. */ }
  const stored = Array.isArray(hosts) ? (hosts as Stored[]).find(host => host?.serverId === serverId)?.connections : undefined;
  const connections = Array.isArray(stored) ? stored : [];
  if (connections.some(({ type, endpoint }) => type === "directSocket" || type === "directPipe" ||
    type === "directTcp" && typeof endpoint === "string" && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(endpoint.trim()))) return { kind: "local" };
  const ssh = connections.find(({ type, host }) => type === "remoteSsh" && typeof host === "string");
  return ssh ? { kind: "ssh", host: ssh.host as string } : { kind: "none" };
}

/**
 * The editor chosen in the workspace header's "Open in" menu for this project, when this app can open the
 * host's folders in it: by `url` over SSH, else on this computer.
 */
export function readEditor(serverId: string, projectId: string | null): { id: string; label: string; url?(path: string): string } | null {
  const stored = projectId && readAppStorage(`${PREFERRED_EDITOR_KEY}:${JSON.stringify([serverId, projectId])}`) || readAppStorage(PREFERRED_EDITOR_KEY);
  const id = stored?.trim() || "vscode", access = readHostAccess(serverId), known = EDITORS.get(id);
  if (!known || access.kind === "none") return null;
  const [label, scheme] = known;
  return { id, label, url: access.kind === "ssh" ? path => remoteSshUrl(scheme, access.host, path) : undefined };
}

/** Same URL Paseo desktop builds for Remote-SSH folders. */
function remoteSshUrl(scheme: string, host: string, path: string): string {
  // The path of a Windows host begins with its drive, which would run into the host's name.
  const folder = path.replace(/^(?!\/)/, "/").split("/").map(encodeURIComponent).join("/");
  const [user, name] = host.includes("@") ? [host.slice(0, host.lastIndexOf("@")), host.slice(host.lastIndexOf("@") + 1)] : [undefined, host];
  if (scheme === "zed") return `zed://ssh/${user === undefined ? "" : encodeURIComponent(user) + "@"}${encodeURIComponent(name)}${folder}`;
  // Remote-SSH splits the authority on "+", so such a destination goes hex-encoded JSON.
  const destination = !host.includes("+") ? host :
    Array.from(new TextEncoder().encode(JSON.stringify({ hostName: name, user })), byte => byte.toString(16).padStart(2, "0")).join("");
  return `${scheme}://vscode-remote/ssh-remote+${encodeURIComponent(destination)}${folder}?windowId=_blank`;
}
