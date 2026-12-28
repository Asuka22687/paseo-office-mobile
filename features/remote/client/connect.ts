import type { Pc } from "../../../kit/pcs";

/** Opens the page of that PC and starts a session at once. */
export const connectTo = (pc: Pc, fromList = false) => pc.openScreen({ screenId: "remote", params: { connect: String(Date.now()), ...(fromList ? { fromList: "1" } : {}) } });
