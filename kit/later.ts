// SUNSET 0.22.5: Remove this file and unwrap later(…) at call sites. That SDK version includes all of these.
/** What Paseo can be asked for from 0.22.5 on. Before that these are missing. */
export interface Later {
  agents: { ref(id: string): { delete?(options: { timeoutMs: number }): Promise<void> } };
  projects: {
    add?(folder: string): Promise<{ projectId: string; projectDisplayName: string }>;
    remove?(id: string, options: { force: boolean }): Promise<{ status: "removed" } | { status: "blocked"; blocked: { warnings: { code?: string; message: string; params?: Record<string, unknown> }[] }[] }>;
  };
}
export const later = (paseo: object) => paseo as Later;
