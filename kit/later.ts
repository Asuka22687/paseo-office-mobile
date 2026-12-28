// SUNSET 0.22.5: Remove this file and unwrap later(…) at call sites. That SDK version includes all of these.
/** What the program of an AI runs inside of a conversation by itself, as Paseo tells of it. */
export interface Subagent { id: string; title: string | null; description: string | null; status: "running" | "completed" | "failed" | "canceled"; createdAt: string; archivedAt?: string | null }
/** What Paseo can be asked for from 0.22.5 on. Before that these are missing. */
export interface Later {
  /** What a conversation asks the user, one entry for each question. */
  pendingPermissions?: readonly unknown[];
  agents: { ref(id: string): { delete?(options: { timeoutMs: number }): Promise<void>; providerSubagents?: { list(): Promise<{ subagents: readonly Subagent[] }> } } };
  projects: {
    add?(folder: string): Promise<{ projectId: string; projectDisplayName: string }>;
    remove?(id: string, options: { force: boolean }): Promise<{ status: "removed" } | { status: "blocked"; blocked: { warnings: { code?: string; message: string; params?: Record<string, unknown> }[] }[] }>;
  };
}
export const later = (paseo: object) => paseo as Later;
