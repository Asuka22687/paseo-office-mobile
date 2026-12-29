# Paseo Office

![Two phones side by side: the workspace list with subagents branching under the chat that called them, and a project folder with its controls along the bottom](media/en/hero.png)

**Experience Excel, PDF, and your other Office files, a STEP and CAD viewer, and remote desktop in Paseo, all in a refined mobile UI inspired by One UI.**

Paseo Office brings your Windows PC to your phone in a layout built for comfortable one-handed use. Edit spreadsheets, inspect 3D STEP models and CAD drawings, look up parts in Windchill PLM, handle Outlook mail, and review Git commits right from Paseo. When you need full access to the desktop itself, connect with TailRemote over a VPN or through the Paseo relay.

[한국어](README.ko.md)

## Refined mobile UI, inspired by One UI

Every screen keeps content in the upper area and places controls along the bottom so your phone stays comfortable to use on the go.

- **Document first.** Headers and toolbars tuck away as you scroll and return the moment you need them.
- **Bottom-anchored controls.** Primary actions sit in a bottom bar, and menus open as bottom sheets for easy one-handed reach.
- **Built like a native phone app.** Long-press a row to select, drag to pick multiple items, and step back naturally with the system back gesture.
- **Ready for desktop too.** The same panels adapt cleanly to the desktop app with keyboard shortcuts and a denser layout.

## Workspaces and subagents

![The sidebar on a phone, with one part enlarged: three subagents unfolded as branches beneath the workspace that called them](media/en/workspaces.png)

The workspace list in the sidebar puts whatever needs your answer at the top, with what is running right below. When an AI calls other agents to work in the same workspace, they gather beneath it as branches and fold into a single line however many there are. Unfold it to see questions first, then what is running, what failed, and what is done, and tap one to open its chat. The subagents that Claude Code or Codex runs inside its own chat join the same tree. It unfolds wherever the chat stands: under what needs you, under what is running, and in its project. At the top, those that are running or have a question are open without a tap.

An agent that was given a workspace of its own is not a branch. It keeps its own row, marked with `↳` and the name of the chat that asked, and comes up under **Needs attention** only when it has a question for you.

Choose **Newest first** in the `⋯` menu to line up the workspaces and worktrees of all projects under Today, Yesterday, and the days before. The times count what a schedule or another agent has finished, not only your own last message. Cleaning up resting workspaces leaves out every one that belongs to a job still under way.

## Excel, PowerPoint, Word, and PDF

![An Excel workbook open on a phone alongside the desktop workbook and file list](media/en/excel.png)

Open large Excel workbooks on your phone and move through sheets without friction. Tap any cell to edit values or formulas, and apply sorting, filtering, and formatting with touch-friendly controls. When you save, Excel on your Windows PC writes the file directly so formatting and elements not shown on mobile stay intact. PowerPoint, Word, and PDF files render page by page, matching how they appear on your PC.

## CAD drawings and STEP viewer

![A DXF flange drawing open on both mobile and desktop screens](media/en/drawing.png)

Open DWG and DXF drawings directly inside Paseo with no CAD software installed on your phone. Pinch to zoom, toggle layers on and off, and measure distances between two lines or two points. For 3D STEP models, orbit around the assembly, slice section cuts, explode components, and tap any part to inspect its name, check its dimensions, or isolate it on screen.

## Windchill PLM

![A Windchill gear part with attached drawings on mobile, next to the product part list on desktop](media/en/plm.png)

Search Windchill parts by number, name, or project, or paste a whole list of part numbers at once. Walk through the bill of materials, check revisions and lifecycle states, and open linked 3D models or drawings in one tap. Save multiple drawings together or attach them to an email; Paseo Office is strictly read-only and never modifies data on your Windchill server.

## Remote desktop over VPN or relay

![A Windows PC desktop controlled remotely from a phone in portrait and landscape orientations](media/en/remote.png)

When a task calls for the full Windows desktop, TailRemote streams your PC screen to your phone with audio, direct touch or trackpad input, keyboard, clipboard, and file transfer.

- **Direct connection.** Connects over your local network or a VPN such as Tailscale for the lowest latency.
- **Paseo relay.** When your phone cannot reach the PC directly, the session routes through your existing Paseo connection with no port forwarding or VPN setup required.

Paseo Office connects through whichever route works first, keeps probing for a direct path in the background, and switches over automatically during the session.

## Files and Git

![A project folder with documents, drawings, and media on mobile and desktop](media/en/files.png)

Browse and search every drive across all connected Windows PCs, then copy, move, zip, or delete files with undo support. Preview photos and videos in place, and attach any file directly to your AI chat. Inside Git repositories, inspect diffs line by line, commit, push, and browse commit history. When both sides have new commits, **Sync** pulls and pushes in one tap.

## Tables in chat

Every table in an AI reply gets two buttons under it. **Copy table** pastes into Excel, Word or Outlook as a real table on a PC, with part numbers such as `0012` or `1-2` left as written, and as tab-separated text from a phone. **Copy as image** puts a clean picture of the whole table on the clipboard, ready for a messenger, including the columns you would have to swipe to.

## Outlook mail

![An Outlook inbox on mobile and an open message with drawing attachments on desktop](media/en/mail.png)

Read, search, reply to, and file messages from Outlook on your PC. Attachments open directly in the built-in viewers, so a spreadsheet or CAD drawing sent by email is ready to inspect in a single tap.

## Hardware monitor

![Hardware monitor graphs and drive space in a bottom sheet on a phone and beside the sidebar on a computer](media/en/monitor.png)

At the bottom of the sidebar, each connected PC shows live CPU, RAM, GPU, VRAM, and disk usage, with readings changing color whenever they pass 80%. Tap it to open the full view, rising as a bottom sheet on your phone, with 10-minute graphs, NVIDIA GPU temperature and power, network speed, and free space per drive. The programs using the most CPU and memory appear right beside each meter, and you can collapse or hide individual PCs anytime.

*The screenshots show the plugin's actual interface populated with invented sample data.*

## Language

The interface follows the language of the Paseo app, which follows your system unless you chose another. English and Korean are included. Any other language shows English.

## Setup

You need a Windows PC with Paseo 0.23.0 or later, Node.js 22 or later, npm and Git. The Paseo app on your phone has to be 0.23.0 or later as well.

```sh
paseo plugin add https://github.com/Asuka22687/paseo-office-mobile
```

What the PC needs depends on what you want to use:

- **Office files:** Excel, PowerPoint and Word. `.xlsx` files open without Excel, and are saved with it.
- **Mail:** classic Outlook.
- **STEP models:** FreeCAD.
- **Windchill:** Python 3.

Mail, Windchill and remote control are off until you turn them on. Each PC has its own switches in the plugin's settings.

### Windchill

Write the address of your server and the ID of the product to look in to `%LOCALAPPDATA%\paseo-office\settings\windchill.env` on the PC:

```dotenv
WINDCHILL_URL=https://plm.example.org/Windchill
WINDCHILL_PRODUCT=OR:wt.pdmlink.PDMLinkProduct:12345
```

Then turn Windchill on and enter your account in the plugin's settings. The plugin only reads from Windchill, through its OData services (`ProdMgmt`, `CADDocumentMgmt` and `DataAdmin`), and keeps a copy of the part list on the PC.

Sites name their attributes differently. Set only those that differ from the defaults, and leave one empty to do without it:

| Setting | Default | What it is |
| --- | --- | --- |
| `WINDCHILL_FIELD_DESCRIPTION` | `DESCRIPTION` | Description of a part or drawing |
| `WINDCHILL_FIELD_VENDOR` | `VENDOR` | Manufacturer |
| `WINDCHILL_FIELD_PARTNUMBER` | `PARTNUMBER` | Second part number |
| `WINDCHILL_FIELD_DESIGNER` | `DESIGNER` | Designer |
| `WINDCHILL_FIELD_MATERIAL` | `MATERIAL` | Material |
| `WINDCHILL_FIELD_FINISH` | `FINISH` | Surface finish |
| `WINDCHILL_FIELD_CUSTOMER` | none | Customer of a project folder |
| `WINDCHILL_FIELD_PROJECT` | none | Project of a project folder |
| `WINDCHILL_FIELD_PROPOSED` | none | Proposal date of a project folder |

The account is sent with every request, so the address has to begin with `https://`. For a server inside your network that has no HTTPS, add `WINDCHILL_ALLOW_HTTP=1`.

## What it can reach

Install it only on a PC you trust, and share access only with people who may use that PC.

- File and Git actions change files on the PC. Outlook sends mail as the signed-in user. Remote control gives full use of the desktop.
- The Windchill account is stored in plain text in `windchill.env`, for the Windows user who runs Paseo.
- Documents with a password or a sensitivity label are opened by Office on the PC, with the rights of the signed-in user. The plugin never removes a label. It leaves these documents out of AI attachments and refuses a message that names one as `@"file"`.
- Installing on Windows downloads a pinned [TailRemote](https://github.com/LewisOrton/tailremote) release and checks its hashes, even when remote control stays off. TailRemote is a separate program under AGPL-3.0.

## Credits

Built on [Paseo Folder Explorer](https://github.com/wangfh5/paseo-folder-explorer). MIT license, see [LICENSE](LICENSE) and the [third-party notices](THIRD_PARTY_NOTICES.md).

Remote control runs the official [TailRemote](https://github.com/LewisOrton/tailremote) release, unmodified and as a separate program (AGPL-3.0). DWG files are read with [LibreDWG](https://github.com/mlightcad/libredwg-web) (GPL-3.0). Both are downloaded at install and are not part of this repository. Paseo Office is not affiliated with TailRemote, Tailscale or Samsung. One UI is a trademark of Samsung Electronics.
