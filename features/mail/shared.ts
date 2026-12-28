import { defineRpc } from "../../host/contract";
import { z } from "zod";
import { repeatable } from "../../core/shared/repeat";

// Mail from the classic Outlook on the PC, read and sent through Outlook itself. An Outlook that is not open takes long to start.

/** In what the PC says of a change that Outlook may have made before it went away. */
export const UNSURE = "it's unclear if this finished";

const num = z.number();
const text = z.string();
const flag = z.boolean();
const empty = z.object({});
const ack = z.object({ ok: flag });
const person = z.object({ name: text, address: text });
export type MailPerson = z.infer<typeof person>;

export const mailStatusRpc = repeatable(defineRpc({
  name: "mail.status",
  input: empty,
  /** Of the default Inbox. */
  output: z.object({ unread: num }),
}));

const folder = z.object({
  id: text,
  storeId: text,
  name: text,
  depth: num,
  unread: num,
  /** inbox, sent, drafts, deleted, junk, outbox, other, or store for the root of a mailbox or data file. */
  kind: text,
  /** On store rows: the mailbox that holds the default Inbox. */
  mailbox: flag.optional(),
});
export type MailFolder = z.infer<typeof folder>;

export const mailFoldersRpc = repeatable(defineRpc({
  name: "mail.folders",
  input: empty,
  output: z.object({ folders: z.array(folder) }),
}));

/**
 * How the user arranged the folder pane, kept on the PC so the phone and the desktop agree.
 * Keys are folder ids (a store's root folder id for a mailbox row); `order` is keyed by the
 * parent's id, `""` for the mailboxes themselves.
 */
export const folderLayout = z.object({
  order: z.record(text, z.array(text)),
  /** Overrides the default: mailboxes holding the Inbox open, everything else closed. */
  expanded: z.record(text, flag),
  /** On a computer only the pictures of the folders are there. Unset, the width of its window decides. */
  narrow: flag.optional(),
});
export type MailFolderLayout = z.infer<typeof folderLayout>;
export type LayoutChange = Partial<MailFolderLayout>;
export const changedLayout = (layout: LayoutChange | undefined, change: LayoutChange): MailFolderLayout =>
  ({ ...layout, ...change, order: { ...layout?.order, ...change.order }, expanded: { ...layout?.expanded, ...change.expanded } });

export const mailLayoutRpc = defineRpc({ name: "mail.layout", input: empty, output: folderLayout });
/** Only what changes travels: a device may not have been able to read the rest, or know it as it was before another changed it. */
export const mailSaveLayoutRpc = defineRpc({ name: "mail.save-layout", input: folderLayout.partial(), output: folderLayout });

const listItem = z.object({
  id: text,
  subject: text,
  from: text,
  /** The beginning, as a list shows it. So is `preview`. */
  to: text,
  /** ISO time in UTC, or null when Outlook has none. */
  received: text.nullable(),
  unread: flag,
  importance: num,
  hasAttachments: flag,
  kind: text,
  preview: text,
});
export type MailListItem = z.infer<typeof listItem>;

/** The most messages of one list request. */
export const MAIL_ROWS = 200;
export const mailListRpc = repeatable(defineRpc({
  name: "mail.list",
  input: z.object({
    /** Omitted for the default Inbox. */
    folderId: text.optional(),
    storeId: text.optional(),
    query: text.optional(),
    unreadOnly: flag.optional(),
    offset: num.int().min(0),
    limit: num.int().min(1).max(MAIL_ROWS),
  }),
  output: z.object({
    folder: z.object({ name: text }),
    total: num,
    items: z.array(listItem),
  }),
}));

const attachment = z.object({ index: num, name: text, size: num });
export type MailAttachment = z.infer<typeof attachment>;

const reply = z.object({ id: text, mode: z.enum(["reply", "replyAll", "forward"]) });
export type ReplyMode = z.infer<typeof reply>["mode"];
/** What was written in a form. */
const mail = z.object({
  to: z.array(text),
  cc: z.array(text),
  bcc: z.array(text),
  subject: text,
  text: text,
  replyTo: reply.optional(),
  /** Files on the PC to attach. */
  attachments: z.array(text).optional(),
  policy: text.min(1).optional(),
  /** The draft it went on from, which is deleted once this one is sent or saved, unless it was changed on the PC since. */
  replaces: z.object({ id: text, changed: text }).optional(),
  /** The form it was written in. */
  request: text,
});
/** Whether a draft is still as it was `saved`. Exchange itself touches one right after that. */
export const untouched = (saved: string, now = "") => Date.parse(now) - Date.parse(saved) < 60_000;

export const mailGetRpc = repeatable(defineRpc({
  name: "mail.get",
  input: z.object({ id: text, markRead: flag.optional() }),
  output: z.object({
    id: text,
    subject: text,
    from: person,
    /** Names as Outlook lists them, with "; " between. */
    to: text,
    cc: text,
    received: text.nullable(),
    unread: flag,
    wasUnread: flag,
    /** Where it is, when it was marked read just now. */
    folderId: text.optional(),
    importance: num,
    /** Rights protected (encrypted) mail, shown because Outlook allows this user to read it. */
    protected: flag,
    /** Only of one that was not sent: when it was last changed, */
    draft: text.optional(),
    /** and what it was written as, for a form to go on with it. Not of one that was written or changed on the PC. */
    form: mail.optional(),
    sensitivity: num.int().min(0).max(3).nullable(),
    /** A whole HTML page for an HtmlFrame, with scripts removed. It asks for its pictures itself, by the numbers of the attachments they are. */
    page: text,
    attachments: z.array(attachment),
  }),
}));
export const mailPictureRpc = repeatable(defineRpc({
  name: "mail.picture",
  input: z.object({ id: text, index: num }),
  /** A data URL that ends in `#paseo-` and the number, or nothing when it cannot be shown. */
  output: z.object({ picture: text }),
}));

/** Asked again only for a viewer, where the PC goes on with the same copy. In a folder of the user it would leave a second one. */
export const mailAttachmentRpc = repeatable(defineRpc({
  name: "mail.attachment",
  input: z.object({
    id: text,
    index: num,
    /** The folder to save it in. Without one it goes to the plugin's cache, for a viewer. */
    to: text.optional(),
  }),
  output: z.object({ path: text, name: text, size: num }),
}));

export const mailImageRpc = repeatable(defineRpc({
  name: "mail.image",
  input: z.object({ path: text }),
  output: z.object({ mime: text, data: text }),
}));

export const mailPrepareRpc = repeatable(defineRpc({
  name: "mail.prepare",
  input: reply,
  output: z.object({ to: z.array(person), cc: z.array(person), subject: text, attachments: num }),
}));

const colleague = z.object({ name: text, address: text, /** Their job and department. */ about: text, group: flag.optional() });
export type MailColleague = z.infer<typeof colleague>;
/** People of the company whose name, English name or address the letters may begin. `reason` says why there can be none. */
export const mailPeopleRpc = defineRpc({
  name: "mail.people",
  input: z.object({ text: text.min(1).max(100) }),
  output: z.object({ people: z.array(colleague), reason: text.optional() }),
});

export const mailPoliciesRpc = repeatable(defineRpc({
  name: "mail.policies",
  input: empty,
  output: z.array(z.object({ id: text, name: text, description: text })),
}));

export const mailSendRpc = defineRpc({
  name: "mail.send",
  /** `draft`: save to Drafts instead of sending. */
  input: mail.extend({ draft: flag.optional() }),
  /** `id`: the draft it became, last `changed` then. */
  output: z.object({ sent: flag, id: text.optional(), changed: text.optional() }),
});
/**
 * A phone ends an app that is out of its sight when it needs the room, and with it what was being written there. So the PC hears of an
 * unfinished mail when the app leaves the screen, and puts it among the drafts when nobody is back soon.
 */
export const mailAwayRpc = defineRpc({
  name: "mail.away",
  input: z.object({ request: text, /** Missing when the app is back. */ mail: mail.optional(), /** Nothing of it is to be kept. */ over: flag.optional() }),
  output: ack,
});

/**
 * Marks, deletes or moves messages. A moved one gets a new id (`now`); with it and the folder it came from,
 * `restore` puts it back. Few at a time: a phone's request may not take long.
 */
export const MAIL_BATCH = 10;
const place = { folderId: text.optional(), storeId: text.optional() };
export const mailArrangeRpc = defineRpc({
  name: "mail.arrange",
  input: z.object({
    action: z.enum(["read", "unread", "delete", "move", "restore"]),
    items: z.array(z.object({ id: text.min(1), ...place })).min(1).max(MAIL_BATCH),
    /** Where `move` goes. */
    ...place,
    /** Also delete what is in Deleted Items already, for good. */
    forever: flag.optional(),
  }),
  output: z.object({ done: z.array(z.object({ id: text, now: text.optional(), ...place })), reason: text }),
});
export type MailArrange = z.infer<typeof mailArrangeRpc.input>["action"];

export const mailSyncRpc = defineRpc({ name: "mail.sync", input: empty, output: ack });

/** Outlook puts the address of somebody it has no name for in the place of the name, between two '. */
export const personLabel = ({ name, address }: MailPerson) => name && address && name.replace(/^'|'$/g, "").toLowerCase() !== address.toLowerCase() ? `${name} <${address}>` : address || name;
/** Who they are in short. A name that looks like an address comes with the one that it is not: a mail would go there. */
export const personName = (person: MailPerson) => /[@＠﹫]/.test(person.name) ? personLabel(person) : person.name || person.address;

/** A name with a comma is one person only in quotes, which it cannot have inside then. Neither can one of them stay alone. */
const quoted = (name: string) => /[;,"]/.test(name.replace(/"[^"]*"/g, "")) ? `"${name.replace(/"/g, "'")}"` : name;
export const joinRecipients = (people: string[]) => people.map(quoted).join("; ");
/** An address with a whole domain, or a name in quotes, as which the address may stand once more: `a@b.com <a@b.com>`, `"a@b.com" <a@b.com>`. */
const ADDRESS = /"[^"]*"(?=\s*<)|<([^\s<>;,"]+@[\w-]+(?:\.[\w-]+)+)>|(?<![^\s<>;,"])[^\s<>;,"]+@[\w-]+(?:\.[\w-]+)+(?![^\s;,"]|\s*<)/g;
/** Nobody has two addresses: a column out of Excel, where a field of one line has spaces between the lines. Names may stand beside it, on one side or the other. */
function apart(one: string): string[] {
  const found = [...one.matchAll(ADDRESS)].filter(([text]) => text[0] !== '"').map(({ 0: { length }, 1: inside, index }) => ({ address: inside ?? one.slice(index, index + length), index, end: index + length }));
  const [first, second] = found, alone = first && !second && one.slice(0, first.index) + one.slice(first.end);
  if (!first || alone && /["<>@]/.test(alone)) return [one];
  const before = !!second && first.index > 0;
  const people = found.map(({ address, index, end }, i) => {
    const beside = alone || (before ? one.slice(found[i - 1]?.end ?? 0, index) : one.slice(end, found[i + 1]?.index));
    const name = (beside.split('"').length % 2 ? beside : beside.replace(/"/g, "")).replace(/^[\s;,]+|[\s;,]+$/g, "").replace(/\s+/g, " ");
    return name ? `${quoted(name)} <${address}>` : address;
  });
  return before ? [...people, ...splitRecipients(one.slice(found[found.length - 1].end))] : people;
}
/**
 * Splits what the user typed in a recipient field: `a@b.com; 홍길동, "Kim, Min" <c@d.com>`. A quote that was never closed ends
 * with its line, so that it takes in nobody who is added behind it.
 */
export const splitRecipients = (typed: string): string[] => (typed.match(/(?:"[^"\n]*"?|[^;,\n"])+/g) ?? []).flatMap(part => {
  const one = part.trim();
  return apart((one.split('"').length % 2 ? one : `${one}"`.replace(/\s*""$/, "")).replace(/^"([^"]*)"$/, "$1").trim());
}).filter(Boolean);

/** What the PC says while a window of Outlook waits there for an answer. */
export const STUCK = /^Outlook(?: isn't responding|이 (?:답|응답)하지 않)/;
