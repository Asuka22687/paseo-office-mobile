import type { ClientFeature } from "../../../core/client/feature";
import { registerChatPaths } from "./message";

export const chat: ClientFeature = { id: "chat", register: registerChatPaths };
