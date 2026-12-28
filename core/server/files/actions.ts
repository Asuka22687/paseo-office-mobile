import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, realpath, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { TextDecoder } from "node:util";
import type { archiveRpc, attachRpc, attachSearchRpc, createRpc, extractRpc, iniRpc, inspectRpc, jobRpc, jobStopRpc, jobUndoRpc,
  pieceRpc, propertiesRpc, recycleRpc, renameRpc, transferRpc } from "../../shared/folders";
import { compareNames } from "../../shared/folders";
import { ARCHIVE_EXTENSIONS, DOCUMENT_EXTENSIONS, EXCEL_EXTENSIONS, extensionOf, OLD_OFFICE_EXTENSIONS, PDF_EXTENSIONS } from "../../shared/file-types";
import { listDirectory, mapLimited } from "./folders";
import { changed, folderSize } from "./search";
import { assertPlainOfficeFile, assertPlainPdf, documentLock } from "../office/files";
import { windowsTool } from "../compiler";
import { WorkQueue } from "../memory";
import { hostPath, knownFolder, ownFolders, paseoHome, toClient, WINDOWS } from "../paths";
import { starting } from "../program";
import { type Handler, within } from "../reads";
import { t } from "../../shared/words";

const jobs = new WorkQueue(() => 1, 8), bin = new WorkQueue(() => 1, 8);
// A long copy from a server leaves room for a short one beside it.
const slow = new WorkQueue(() => 2, 16);
const KiB = 1024;

export const readIni: Handler<typeof iniRpc> = async ({path}) => {
  if (extensionOf(path) !== "ini") throw Error(t("Only INI files can be opened."));
  const file = await open(hostPath(path), "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw Error(t("Select a file."));
    const data = Buffer.alloc(Math.min(stat.size, 512 * KiB));
    const { bytesRead } = await file.read(data);
    const bytes = data.subarray(0,bytesRead);
    const truncated = stat.size > bytesRead;
    const bom = bytes.length >= 2 ? bytes.readUInt16BE() : 0;
    let encoding = bom === 0xfffe ? "utf-16le" : bom === 0xfeff ? "utf-16be" : "utf-8";
    let content;
    try { content = new TextDecoder(encoding, {fatal:true}).decode(bytes, {stream:truncated}); }
    catch { content = new TextDecoder(encoding = "euc-kr").decode(bytes); }
    if (content.includes("\0")) throw Error(t("Not a text INI file."));
    return {content, encoding:encoding.toUpperCase(), truncated};
  } finally { await file.close(); }
};

const CHANGED = () => t("Item has changed. Check again.");
// Not the change time: virus and document-security scans move it on files nobody edited.
const versionOf = ({ dev, ino, size, mtimeNs }: Awaited<ReturnType<typeof lstat>> & { mtimeNs: bigint }) => [dev,ino,size,mtimeNs].join("-");
async function inspect(path: string, expected?: string) {
  const info = await lstat(path,{bigint:true}), version = versionOf(info);
  if (expected && version !== expected) throw Error(CHANGED());
  if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) throw Error(t("Links and special files aren't supported."));
  return {version, directory:info.isDirectory(), size:Number(info.size),
    createdAt:Number(info.birthtimeMs),modifiedAt:Number(info.mtimeMs)};
}

const SMALL = 300;
/** Counts a small folder itself. The search program gets the sizes of a large one together with its names. */
async function count(top:string) {
  const sum = {size:0,files:0,directories:0,partial:false}, pending = [top];
  while (pending.length) {
    const dir = pending.pop()!, names = await readdir(dir).catch(()=>{ sum.partial=true; return [] as string[]; });
    if (sum.files+sum.directories+names.length>SMALL) return folderSize(top);
    await Promise.all(names.map(async name=>{
      const child = join(dir,name), info = await lstat(child).catch(()=>null);
      if (info?.isFile()) { sum.size+=info.size; sum.files++; }
      else if (info?.isDirectory()) { pending.push(child); sum.directories++; }
      else sum.partial=true;
    }));
  }
  return sum;
}
export const properties: Handler<typeof propertiesRpc> = async ({path}) => {
  const target = hostPath(path), item = await inspect(target);
  return {...item, files:1, directories:0, partial:false, ...item.directory && await count(target)};
};

async function run(mode:string, args:string[], explain:(reason?:string)=>string, timeout=20000, input="", job?:Job) {
  if (!WINDOWS) throw Error(t("Only supported on Windows PCs."));
  const exe = await windowsTool("files");
  return starting(()=>new Promise<string>((done,fail)=>{
    const child = execFile(exe,[mode,...args],{windowsHide:true,timeout,maxBuffer:16*KiB*KiB,encoding:"utf8"},
      (error,stdout,stderr)=>error ? fail(Error(explain(stderr.trim() || (error.killed ? "late" : "")))) : done(stdout.trim()));
    child.stdin?.on("error",()=>{});
    if (!job) return void child.stdin?.end(input);
    // An open input is how a copy hears that it should stop, to take back what it made. Nothing of an archive has its name before all of it is there.
    child.stdin?.write(input+"\n");
    job.stop = () => mode==="extract" ? void child.kill() : void child.stdin?.end("stop\n");
    if (job.stopped) job.stop();
    if (!child.stdout) return;
    // Pipe chunks need not end at a line break. Destinations follow the progress lines.
    const lines = createInterface({input:child.stdout});
    lines.on("error",()=>lines.close());
    lines.on("line",line=>{ if (/^(?:\d{1,2}|100)$/.test(line)) job.percent=Number(line); });
  }));
}
const archiveError = (reason?:string) =>
  reason==="limit" ? t("Archive exceeds limits. Up to 10,000 items and 4 GB extracted are supported.") :
  reason==="unsupported" ? t("Only ZIP is supported on this version of Windows.") :
  reason==="late" ? t("Archive is too large to read in time. Open it on your PC.") :
  t("Couldn't process the archive. Check the password, file integrity, and disk space.");

/**
 * Changes files with the program that never overwrites and deletes only into the recycle bin. A row is a path, then for a copy
 * or move the folder it goes to and its name there. Returns where a move put them.
 */
async function change(mode:"recycle"|"copy"|"move", rows:string[][], hint:string, timeout?:number, job?:Job) {
  const input = rows.map(row=>row.map(value=>Buffer.from(value).toString("base64")).join("\t")).join("\n")+"\n";
  try {
    const output = await run(mode,[],reason=>{
      const done = Number(reason) || 0;
      if (job?.stopped) return t("Canceled.{0}", (done ? t(" {1} of {0} {0|item|items} already finished.", rows.length, done) : ""));
      return (done ? t("Only {1} of {0} {0|item|items} processed. ", rows.length, done) : t("Couldn't process. "))+hint;
    },timeout,input,job);
    return output.split(/\r?\n/).filter(line=>line.startsWith(">")).map(line=>Buffer.from(line.slice(1),"base64").toString());
  } finally { changed(...rows.flatMap(([source,to])=>mode==="copy" ? [to] : mode==="move" ? [dirname(source),to] : [dirname(source)])); }
}

const same = (a:string,b:string) => a.toLowerCase()===b.toLowerCase();
const inside = (path:string,root:string) => (path+"\\").toLowerCase().startsWith((root.replace(/\\$/,"")+"\\").toLowerCase());
/** Whether a folder of the selection holds this item. Results of a search may be both. */
function covered(path:string, selected:Set<string>) {
  for (let parent=dirname(path); parent!==dirname(parent); parent=dirname(parent)) if (selected.has(parent.toLowerCase())) return true;
  return false;
}

/** An ordinary item that may be deleted, moved or renamed: no drive, link, alias, system or profile folder. */
async function movable(path:string, local=false) {
  const target = hostPath(path);
  const real = await realpath(target);
  // A mapped drive resolves to its share. Any other difference is a link or a short name.
  const network = !local && (real.startsWith("\\\\") || target.startsWith("\\\\"));
  if (!WINDOWS || (local && !/^[a-z]:[\\/]/i.test(path)) || dirname(target)===target ||
      target.slice(2).includes(":") || /[. ](\\|$)/.test(target) || (!network && !same(real,target)))
    throw Error(local ? t("Only regular items on local drives can be changed.") : t("Only regular items can be changed."));
  const protectedPaths = [homedir(),...await ownFolders(),
    process.env.SystemRoot,process.env.ProgramFiles,process.env["ProgramFiles(x86)"],process.env.ProgramData,process.env.LOCALAPPDATA,process.env.APPDATA,
    paseoHome()];
  if (protectedPaths.some(p => p && inside(resolve(p),target)))
    throw Error(t("System and default user folders can't be changed."));
  return target;
}

export const inspectItems: Handler<typeof inspectRpc> = ({paths}) => Promise.all(paths.map(async path=>{
  const {version,directory,size} = await inspect(hostPath(path));
  return {path,version,directory,size};
}));

/** Near 1 MB once it is in base64. */
const PIECE = 768*KiB;
export const piece: Handler<typeof pieceRpc> = async ({path,version:first,index}) => {
  const target = hostPath(path), {version,directory,size} = await inspect(target,first);
  if (directory) throw Error(t("Folders can't be shared. Compress and share it as an archive."));
  const file = await open(target,"r"), length = Math.max(0,Math.min(PIECE,size-index*PIECE));
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(length),0,length,index*PIECE);
    // Another file may have come to its place since it was looked at.
    if (versionOf(await file.stat({bigint:true}))!==version) throw Error(CHANGED());
    if (bytesRead!==length) throw Error(t("Couldn't read the full file."));
    return {version,pieces:Math.max(1,Math.ceil(size/PIECE)),data:buffer.toString("base64")};
  } finally { await file.close(); }
};

// Paseo gives up on an answer after 30 seconds, when the rest is still on its way into the bin.
const RECYCLE_WAIT_MS = 20000;
export const recycle: Handler<typeof recycleRpc> = ({items}) => Promise.race([toBin(items), sleep(RECYCLE_WAIT_MS,undefined,{ref:false}).then(()=>{
  throw Error(t("Still deleting items on this PC. Refresh the folder shortly."));
})]);
const toBin = (items:Parameters<typeof recycle>[0]["items"]) => bin.run(async () => {
  const targets = await Promise.all(items.map(item=>movable(item.path,true)));
  await windowsTool("files");
  await Promise.all(items.map((item,i)=>inspect(targets[i],item.version)));
  // A folder takes what is in it along.
  const all = new Map(targets.map(path=>[path.toLowerCase(),path])), selected = new Set(all.keys());
  await change("recycle",[...all.values()].filter(path=>!covered(path,selected)).map(path=>[path]),t("Check local disk space, Recycle Bin space, and if files are in use."),30*60000);
  return true;
});

const missing = (path:string) => lstat(path).then(()=>false,error=>{
  if ((error as NodeJS.ErrnoException).code==="ENOENT") return true;
  throw error;
});
const RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]) *(?:\.|$)/i;
/** The nearest name Windows allows. */
export const usableName = (name:string) => {
  const next = name.split(/[\\/]/).pop()!.replace(/[\\/:*?"<>|\x00-\x1f]/g,"_").replace(/[. ]+$/,"");
  return !next || RESERVED.test(next) ? "_"+next : next;
};
function checkName(name:string) {
  if (/[\\/:*?"<>|\x00-\x1f]/.test(name) || /[. ]$/.test(name) || !name.trim() || RESERVED.test(name))
    throw Error(t("Invalid name. Don't use \\ / : * ? \" < > | or end with a dot or space."));
  return name;
}

export const rename: Handler<typeof renameRpc> = ({path,name}) => jobs.run(async () => {
  const target = await movable(path), next = join(dirname(target),checkName(name));
  if (target===next) return toClient(next);
  // Changing only upper and lower case keeps the same item.
  if (!same(target,next) && !await missing(next)) throw Error(t("Name already exists."));
  return toClient((await change("move",[[target,dirname(target),name]],t("Check permissions and if the file is in use.")))[0]);
});

export const create: Handler<typeof createRpc> = async ({path,name}) => {
  const target = join(hostPath(path),checkName(name));
  try { await mkdir(target); }
  catch (error) {
    throw Error((error as NodeJS.ErrnoException).code==="EEXIST" ? t("Name already exists.") : t("Couldn't create folder. Check the location and permissions."));
  }
  changed(dirname(target));
  return toClient(target);
};

/** "보고서 (2).xlsx" beside "보고서.xlsx", also counting names this batch already took. */
export function freeName(name:string, directory:boolean, taken:Set<string>) {
  const dot = directory ? "" : extname(name), ext = dot.length>100 ? "" : dot, stem = name.slice(0,name.length-ext.length);
  for (let i=1; i<=1000; i++) {
    // One that is as long as Windows allows gives up its end for the number.
    const mark = " ("+i+")", next = i===1 ? name : stem.slice(0,255-mark.length-ext.length).replace(/[\ud800-\udbff]$/,"")+mark+ext;
    if (!taken.has(next.toLowerCase())) {
      taken.add(next.toLowerCase());
      return next;
    }
  }
  throw Error(t("Too many items with the same name."));
}

export const transfer: Handler<typeof transferRpc> = async ({mode,paths,to,name}) => {
  const dir = hostPath(to);
  if (name) checkName(name);
  const place = await stat(dir,{bigint:true});
  if (!place.isDirectory()) throw Error(t("Select a folder to paste into."));
  // Names already there are read at once: asking a server for each of many files takes long.
  const taken = new Set((await readdir(dir)).map(name=>name.toLowerCase()));
  const sources = await mapLimited(paths,16,async path=>{
    const source = mode==="move" ? await movable(path) : hostPath(path);
    return {source,...await inspect(source)};
  });
  // A selection may span searches and folders. Moving a parent invalidates its children's paths.
  if (mode==="move") {
    const selected = new Set(sources.map(({source})=>source.toLowerCase()));
    if (selected.size!==sources.length) throw Error(t("Same item was selected more than once."));
    const child = sources.find(({source})=>covered(source,selected));
    if (child) throw Error(t("Can't move a folder and its contents together · {0}", basename(child.source)));
  }
  // Files gathered from several folders may include some that are where they should go. A mapped drive and its share are one place.
  const here = await mapLimited(sources,16,async ({source})=>{
    if (mode==="copy" || !taken.has(basename(source).toLowerCase())) return false;
    const from = await stat(dirname(source),{bigint:true});
    return same(dirname(source),dir) || !!place.ino && from.ino===place.ino && from.dev===place.dev;
  });
  const going = sources.filter((_,i)=>!here[i]);
  if (!going.length) throw Error(t("Already in this folder · {0}", basename(sources[0].source)));
  // One folder can have several addresses, as a share of this PC has. What `dir` lies in is told by what it is, not by its name.
  const holders = new Set<string>(), idOf = async (path:string) => {
    const info = await stat(path,{bigint:true}).catch(()=>null);
    return info?.ino ? info.dev+"-"+info.ino : "";
  };
  const canonicalDir = going.some(item=>item.directory) ? await realpath(dir) : dir;
  if (going.some(item=>item.directory)) for (let at=canonicalDir; ; at=dirname(at)) {
    holders.add(await idOf(at));
    if (dirname(at)===at) break;
  }
  holders.delete("");
  await mapLimited(going,16,async ({source,directory})=>{
    if (dirname(source)===source) throw Error(t("Can't copy an entire drive."));
    if (directory && (inside(dir,source) || inside(canonicalDir,await realpath(source)) || holders.has(await idOf(source)))) throw Error(t("Can't put a folder inside itself · {0}", basename(source)));
  });
  const plan = going.map(({source,directory})=>[source,dir,freeName(paths.length===1 && name || basename(source),directory,taken)]);
  return background(JSON.stringify([mode,paths,to,name]),async job=>{
    if (mode==="move") await mapLimited(going,16,({source,version})=>inspect(source,version));
    if (job.stopped) throw Error(t("Canceled."));
    const made = await change(mode,plan,TRANSFER_HINT(),12*3600000,job);
    if (mode==="move") {
      try {
        if (made.length!==going.length) throw Error();
        job.moved = await mapLimited(going.map(({source},i)=>({path:made[i],original:source})),16,
          async row=>({...row,version:(await inspect(row.path)).version}));
      } catch { throw Error(t("Move finished, but the result can't be undone. Check the destination folder.")); }
    }
    return toClient(dir);
  });
};
const TRANSFER_HINT = () => t("Check free space, permissions, and if files are in use.");

export const jobUndo: Handler<typeof jobUndoRpc> = async ({id}) => {
  const job = running.get(id), rows = job?.moved;
  if (!job || !rows) throw Error(t("Time to undo has expired."));
  const back = rows.map(({path,original})=>[path,dirname(original),basename(original)]);
  const check = async () => mapLimited(rows,16,async ({path,original,version})=>{
    if (!await missing(original)) throw Error(t("Didn't undo because that name already exists in the original location."));
    await inspect(path,version);
  });
  await check();
  if (job.moved!==rows) throw Error(t("Undo has already started."));
  job.moved = undefined;
  return background("undo|"+id,async next=>{
    try {
      await check();
      if (next.stopped) throw Error(t("Canceled."));
      await change("move",back,TRANSFER_HINT(),12*3600000,next);
    } catch (error) {
      // A file may only have been open. What has not gone back is still on offer.
      const left = await mapLimited(rows,16,row=>inspect(row.path,row.version).then(()=>[row],()=>[]));
      if (left.some(row=>row.length)) Object.assign(job,{moved:left.flat(),finished:Date.now()});
      throw error;
    }
    return toClient(back[0][1]);
  });
};

// Attachments also have to be well formed. A mention in a prompt needs a confirmed lock.
function protection(file: string) {
  const ext = extensionOf(file);
  if (PDF_EXTENSIONS.includes(ext)) return "pdf";
  // A web page may be named .xls. Templates, add-ins and Visio drawings use Office locks too.
  if (OLD_OFFICE_EXTENSIONS.includes(ext) || /^(?:xl[ta]|vs[dst]|xps)[mx]?$/.test(ext)) return "container";
  if (EXCEL_EXTENSIONS.includes(ext) || DOCUMENT_EXTENSIONS.includes(ext)) return "office";
  if (/^p[a-z]{3,5}$/.test(ext)) return "wrapped";
}
async function locked(file: string, kind: ReturnType<typeof protection>) {
  return kind === "wrapped" ? encrypted(file) : !!kind && !!await documentLock(file);
}

async function attachable(path:string) {
  const file = hostPath(path), info = await stat(file);
  if (info.isFile()) {
    const kind = protection(file);
    if (kind === "pdf") await assertPlainPdf(file);
    else if (kind === "office") await assertPlainOfficeFile(file,[extensionOf(file)],"Office");
    else if (await locked(file, kind)) throw Error("encrypted");
  }
  const name = basename(file) || file, size = info.isFile() ? Math.max(1,Math.round(info.size/KiB)).toLocaleString()+" KB" : t("Folder");
  return { id:file.toLowerCase(), identifier:size, title:name, subtitle:dirname(file), url:pathToFileURL(file).href, resourceType:"file",
    text:t("{0}It's on this PC, so open it at the path below.\n{1}", (info.isFile()?t("File attached by the user. "):t("Folder attached by the user. ")), file) };
}
/** Other files the company's protection wraps, such as .pfile, .ptxt and .pjpeg. Only it puts these into containers. */
async function encrypted(path:string) {
  const file = await open(path,"r");
  try {
    const { buffer } = await file.read(Buffer.alloc(6),0,6,0);
    return buffer.toString("latin1")===".pfile" || buffer.readUInt32BE(0)===0xd0cf11e0;
  } finally { await file.close(); }
}

// Paseo rich-text/internal/grammar.ts, FILE_MENTION. Never let a prompt connect to another file server.
const shareHost = (path: string) => /^[\\/]{2}([^\\/]+)/.exec(path)?.[1].toLowerCase();
export async function lockedIn({ text, cwd }: { text: string; cwd: string }) {
  const mentions = text.matchAll(/(?<![\w+])@"((?:\\.|[^"\\\r\n])+)"/g), host = shareHost(cwd);
  const seen = new Set<string>();
  let names = "";
  const until = Date.now() + 3000;
  // Share one iterator. A stalled drive occupies one reader, not the whole queue.
  async function read() {
    for (const [, raw] of mentions) {
      if (Date.now() >= until || names.length > 300) return;
      const path = raw.replace(/\\(.)/g, "$1");
      if (/^[\\/]{2}[?.][\\/]/.test(path)) continue;
      const file = resolve(cwd, path), remote = shareHost(file), kind = protection(file);
      if (!kind || remote && remote !== host || seen.has(file)) continue;
      seen.add(file);
      try {
        if (!(await lstat(file)).isFile() || Date.now() >= until) continue;
        if (await locked(file, kind)) names += (names ? ", " : "") + basename(file);
      } catch { /* Only a known lock refuses the message. */ }
    }
  }
  await within(Promise.all(Array.from({ length: 4 }, read)), Math.max(0, until - Date.now()));
  if (!names) return;
  // Paseo discards the whole decision above 400 characters. Keep complete filenames.
  if (names.length > 300) names = names.slice(0, names.lastIndexOf(", ", 300)) + "…";
  return t("Encrypted or password-protected files aren't sent to AI: {0}. Remove them and send again.", names);
}

export const attach: Handler<typeof attachRpc> = async ({paths}) => {
  const found = await Promise.all(paths.map(path=>attachable(path).catch(()=>null)));
  return { items:found.filter(item=>item!==null), skipped:paths.filter((_,i)=>!found[i]).map(path=>basename(path)) };
};

export const attachSearch: Handler<typeof attachSearchRpc> = async ({query}) => {
  const lists = await Promise.all((["Downloads","Desktop"] as const).map(async name=>
    (await listDirectory({path:await knownFolder(name),showHidden:false,details:true}).catch(()=>({entries:[]}))).entries));
  // A name from a Mac has the letters of each syllable apart.
  const plain = (text:string) => text.normalize().toLowerCase(), words = plain(query).split(/\s+/);
  const newest = lists.flat().filter(entry=>words.every(word=>plain(entry.name).includes(word)))
    .sort((a,b)=>b.modifiedAt-a.modifiedAt).slice(0,20);
  return {items:newest.length ? (await attach({paths:newest.map(entry=>entry.path)})).items : []};
};

function archivePath(path:string) {
  if (!ARCHIVE_EXTENSIONS.includes(extensionOf(path))) throw Error(t("Unsupported archive format."));
  return hostPath(path);
}

/** What is in each folder by name. A phone, which shows one of them at a time, is slow to compare names. */
const inOrder = (rows:string[][]) => rows.map(row=>({row,parts:row[1].split("/")})).sort(({parts:a},{parts:b})=>{
  let i=0, order=0;
  while (!order && i<a.length && i<b.length) order=compareNames(a[i],b[i++]);
  return order || a.length-b.length;
}).map(({row})=>row);

export const archive: Handler<typeof archiveRpc> = ({path}) => jobs.run(async () => {
  const target = archivePath(path);
  const {version} = await inspect(target);
  const output = await run("list",[target],archiveError).catch(async error=>{
    // A file in use says so itself.
    await (await open(target,"r")).close();
    throw error;
  });
  const rows = output ? output.split(/\r?\n/).map(line=>line.split("\t")) : [], left = Number(rows.at(-1)?.[0]==="-" && rows.pop()![1]);
  await inspect(target,version);
  return {version,left,entries:inOrder(rows).map(([size,path])=>({path,directory:size==="D",size:size==="D"?0:Number(size)}))};
});

// Extract in a private, new sibling. The program gives only a complete tree its name, one that is free.
async function extractToFolder(job:Job, target:string, version:string, dir:string) {
  await windowsTool("files");
  await inspect(target,version);
  // One that is a day old was left when the PC went off meanwhile.
  await Promise.all((await readdir(dir)).filter(name=>/^\.paseo-unpack-\w{6}$/.test(name)).map(async name=>{
    const old = join(dir,name), info = await lstat(old).catch(()=>null);
    if (info?.isDirectory() && Date.now()-info.mtimeMs>86400000) await rm(old,{recursive:true,force:true}).catch(()=>{});
  }));
  // Node's own way to such a name (mkdtemp) ends at 260 letters.
  const stage = join(dir,".paseo-unpack-"+randomUUID().slice(0,6));
  await mkdir(stage);
  try {
    return toClient(await run("extract",[target,stage],reason=>job.stopped ? t("Canceled.") : archiveError(reason),2*3600000,"",job).finally(()=>changed(dir)));
  } catch (error) {
    await rm(stage,{recursive:true,force:true}).catch(()=>{});
    throw error;
  }
}

// The relay times out long requests. Only the short status read can be retried.
export type Job = {key:string; over?:Promise<void>; result?:string; error?:unknown; finished?:number; percent?:number; stopped?:boolean; stop?:()=>void; moved?:{original:string;path:string;version:string}[]};
const running = new Map<string,Job>();
export function background(key:string, task:(job:Job)=>Promise<string>) {
  for (const [id,job] of running) {
    if (job.finished && (Date.now()-job.finished>300000 || running.size>=64)) running.delete(id);
    else if (!job.finished && !job.stopped && job.key===key) return id;
  }
  const id = randomUUID(), queued = new AbortController();
  const job:Job = {key, stop:()=>queued.abort()};
  running.set(id,job);
  job.over = slow.run(()=>{
    job.stop=undefined;
    return task(job);
  },undefined,queued.signal).then(
    value=>{ job.result=value; },
    error=>{ job.error=error || Error(t("Couldn't complete the action.")); },
  ).finally(()=>{ job.stop=undefined; job.finished=Date.now(); });
  return id;
}
export const extract: Handler<typeof extractRpc> = async ({path,version,to}) => {
  const target = archivePath(path), dir = to ? hostPath(to) : dirname(target);
  return background([target,version,dir].join("|"),job=>extractToFolder(job,target,version,dir));
};
export const jobState: Handler<typeof jobRpc> = async ({id}) => {
  const job=running.get(id);
  if (!job) throw Error(t("No result received. Reopen the folder to check."));
  await within(job.over,1000);
  if (job.error) throw job.error;
  return {result:job.result ?? null, percent:job.percent ?? null};
};
function end(job?:Job) {
  if (!job || job.finished || job.stopped) return false;
  job.stopped=true;
  job.stop?.();
  return true;
}
export const jobStop: Handler<typeof jobStopRpc> = async ({id}) => end(running.get(id));

export function closeActions() {
  for (const queue of [jobs,bin,slow]) queue.close();
  // Paseo soon ends this process and all it has started. A copy cut off by that would stay as a half file, as long as the whole one.
  running.forEach(end);
  running.clear();
}
