import type { ServerFeature } from "../../../core/server/features";
import { shown } from "../../../core/server/files/shown";
import { shareReads } from "../../../core/server/reads";
import { locateRpc } from "../shared";
import { locate } from "./locate";
import { workedIn } from "./worked";

export const chat: ServerFeature = { id: "chat", register(server) {
  server.handle(locateRpc, shareReads(async (input, { paseo }) => {
    const places = await locate(input, () => workedIn(paseo, input.chat));
    shown(places.flatMap(place => place && !place.directory ? place.path : []), true);
    return places;
  }));
} };
