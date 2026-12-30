import { type Paseo } from "./plans";

type Report = Awaited<ReturnType<Paseo["usage"]["list"]>>["reports"][number];
/** The limits of an account: how much of each is used in percent, when it renews, and how long it is. */
export const windowsOf = ({ report }: Report) => report.status === "available" ? report.windows.map(({ usedPct, resetsAt, label, shortLabel }) => ({ used: usedPct ?? 0, end: Date.parse(resetsAt ?? "") || 0, label: shortLabel || label })) : [];
/** When the limits renew that are used up in the account of a conversation, if Paseo can tell which account that is. */
export async function renewal(paseo: Paseo, agentId: string, now: number) {
  const { reports } = await paseo.usage.list({ agentId, forceRefresh: true });
  const ends = reports.length === 1 ? windowsOf(reports[0]).filter(({ used, end }) => used >= 99.5 && end > now).map(({ end }) => end) : [];
  return ends.length ? Math.max(...ends) : undefined;
}
