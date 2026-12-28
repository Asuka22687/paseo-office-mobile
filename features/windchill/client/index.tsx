import type { ClientFeature } from "../../../core/client/feature";
import { deferred } from "../../../kit/design/ui";
import { WindchillAccount } from "./account";
import { t } from "../../../core/shared/words";

export const windchill: ClientFeature = {
  id: "windchill",
  toggle: { label: "Windchill", hint: t("Show in left menu"), words: [t("windchill")],
    Below: ({ note, ...props }) => <WindchillAccount {...props} user={note.user ?? ""} /> },
  page: { title: "Windchill", icon: "Boxes", Screen: deferred(async () => (await import("./screen")).WindchillScreen) },
};
