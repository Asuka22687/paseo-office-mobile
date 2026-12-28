import { spawn, type ChildProcess } from "node:child_process";
import { statfs } from "node:fs/promises";
import { cpus, freemem, totalmem, uptime, hostname } from "node:os";
import { createInterface } from "node:readline";
import { monitor as stats, limit, display, type Metric, type Stats } from "../shared";
import { windowsTool } from "../../../core/server/compiler";
import type { FeatureServer, ServerFeature } from "../../../core/server/features";
import { t } from "../../../core/shared/words";

const windows = process.platform === "win32";
const mib = 1048576;
const num = (s?: string) => s && Number.isFinite(+s) ? +s : null;
const pct = (a: number, b: number) => b > 0 ? Math.max(0, Math.min(100, Math.round(a/b*1000)/10)) : null;
const size = (v: number) => {
  const unit = v < 1 ? 0 : Math.min(4,Math.floor(Math.log2(v)/10));
  const n = v/1024**unit;
  return n.toFixed(unit && n < 100 ? 1 : 0)+" "+["B","KiB","MiB","GiB","TiB"][unit];
};
function capacity(key: string, label: string, used: number, total: number): Metric {
  const [some,unit]=size(used).split(" "), all=size(total);
  return { key, label, value: pct(used,total), detail: some+(all.endsWith(" "+unit) ? "" : " "+unit)+" / "+all };
}
type Card = { name: string; id: string; busy: number|null; used: number|null; total: number;
  ram?: number|null; shared?: number; enc: number|null; dec: number|null; extra?: string };

export function nvidia(line: string): Card | null {
  const [id,name,u,m,all,e,d,temp,power] = line.split(",").map(s=>s.trim());
  if (!name || !num(all) || num(id) === null) return null;
  return { id: "nv"+id, name, busy:num(u), used:num(m)===null ? null : +m*mib, total:+all*mib,
    enc:num(e), dec:num(d), extra:[num(temp)!==null && Math.round(+temp)+"°C", num(power)!==null && Math.round(+power)+" W"].filter(Boolean).join(" · ") };
}

export function gpuRows(cards: Card[], nv: Card[]): Metric[] {
  const rows: Metric[] = [];
  const extras = nv.filter(n=>!cards.some(c=>c.name===n.name));
  for (const card of [...cards, ...extras]) {
    // Equal model names do not imply the same DXGI and NVIDIA device order.
    const match = extras.includes(card) ? card : cards.filter(c=>c.name===card.name).length===1
      ? nv.find(n=>n.name===card.name) : undefined;
    const { name, id, ram, shared } = card;
    const used = match?.used ?? card.used, total = match?.total ?? card.total;
    const enc = match?.enc ?? card.enc, dec = match?.dec ?? card.dec;
    rows.push({ key:"gpu"+id, label:name, value:match?.busy ?? card.busy, detail:match?.extra });
    if (shared && ram != null && (!total || total<=512*mib || used==null))
      rows.push(capacity("s"+id,t("Shared memory"),ram,shared));
    else if (total && used!=null) rows.push(capacity("v"+id,"VRAM",used,total));
    rows.push({ key:"e"+id, label:t("Encode"), value:enc });
    rows.push({ key:"d"+id, label:t("Decode"), value:dec });
  }
  return rows;
}

/** Windows' own programs by what they do. All others go by the name of their file. */
const OWN = (): Record<string, string> => ({ MsMpEng:t("Windows Defender"), TiWorker:t("Windows Update"), SearchIndexer:t("Windows Search"), svchost:t("Windows Services"), System:"Windows" });
/** What a calm PC does is no news. */
const BUSY = 5;

function cpu() {
  let idle=0, total=0;
  const cores = cpus();
  for (const { times } of cores) {
    idle += times.idle;
    for (const n of Object.values(times)) total += n;
  }
  return { idle, total, name:t("{0} {0|core|cores}", cores.length) };
}

const every=2000, hung=10000, retry=60000;

// One sampler for all connected clients. It runs for days, so it starts again what exits or could not start.
function sample(emit: (rows:Metric[])=>void, looked: ()=>boolean) {
  let previous=cpu(), stopped=false, helper: ChildProcess | undefined, smi: ChildProcess | undefined;
  let helperAfter=Infinity, smiAfter=0, smiAt=0;
  let disks: Metric[]=[], cards: Card[]=[], network: Metric[]=[], pending=0;
  let diskSize=0, diskUsed=0, busy: string[]=[], big="";
  function noDisks() { disks=[]; diskSize=diskUsed=0; }
  function disk(name: string, total: number, free: number) {
    diskSize+=total;
    diskUsed+=total-free;
    disks.push({ ...capacity(name,name,total-free,total), free:size(free) });
  }
  const nv = new Map<string,Card>();
  function lines(file:string, args:string[], receive:(s:string)=>void, end:()=>void) {
    let child:ChildProcess;
    // Windows sometimes refuses to start a program, which Node throws at once. In a timer that would end the plugin.
    try { child=spawn(file,args,{windowsHide:true,stdio:["pipe","pipe","ignore"]}); } catch { return void end(); }
    child.on("error",()=>{});
    child.stdin!.on("error",()=>{});
    createInterface({input:child.stdout!}).on("error",()=>child.kill()).on("line",receive);
    child.on("close",end);
    return child;
  }
  function startNv() {
    if (smi || stopped || Date.now()<smiAfter) return;
    smiAt=Date.now();
    smi=lines("nvidia-smi",["--query-gpu=index,name,utilization.gpu,memory.used,memory.total,utilization.encoder,utilization.decoder,temperature.gpu,power.draw",
      "--format=csv,noheader,nounits","-l","2"], line=>{
      const card=nvidia(line);
      if (!card) return;
      smiAt=Date.now();
      nv.set(card.id,card);
    },()=>{
      smi=undefined;
      smiAfter=Date.now()+retry;
      nv.clear();
    });
  }
  function receive(line:string) {
    const [kind,name,id,u,v,all,r,s,e,d]=line.split("|");
    if (kind==="D") {
      if (!name) noDisks();
      else if (num(id)!==null && num(u)!==null && +id>=+u && +u>=0) disk(name,+id,+u);
    }
    if (kind==="G" && name && id && num(all)!==null && num(s)!==null && d!==undefined) {
      cards.push({ name,id,busy:num(u),used:num(v),total:+all,ram:num(r),shared:+s,enc:num(e),dec:num(d) });
      if (/nvidia/i.test(name)) startNv();
    }
    if (kind==="C" && (num(id)??0)>=BUSY) busy.push(`${OWN()[name] ?? name} ${id}%`);
    if (kind==="R" && num(id)!==null) big=" · "+(OWN()[name] ?? name)+" "+size(+id);
    if (kind==="N" && id!==undefined) {
      network=[{key:"rx",label:t("Download"),value:num(name),rate:true},{key:"tx",label:t("Upload"),value:num(id),rate:true}];
      pending=0;
      publish();
    }
  }
  function publish() {
    if (stopped) return;
    const now=cpu(), delta=now.total-previous.total;
    const total=totalmem(), ram=capacity("ram","RAM",total-freemem(),total);
    emit([{key:"cpu",label:"CPU",detail:busy.join(" · ")||now.name,value:pct(delta-now.idle+previous.idle,delta)},
      {...ram,detail:ram.detail+big}, ...gpuRows(cards,[...nv.values()]), ...network, ...disks,
      capacity("disk",t("Disk"),diskUsed,diskSize)]);
    previous=now;
  }
  let tick=0;
  function fresh() { cards=[]; busy=[]; big=""; }
  function forget() { helper=undefined; fresh(); network=[]; tick=0; }
  function startHelper() {
    const ended=()=>{ forget(); helperAfter=Date.now()+retry; };
    helperAfter=Infinity;
    // The first build can fail while Windows is still busy starting.
    void windowsTool("monitor/monitor").then(exe=>{
      if (stopped) return;
      pending=0;
      helper=lines(exe,[],receive,ended);
      poll();
    }).catch(ended);
  }
  function poll() {
    // Neither may end while a driver holds it. Its old readings must not stay, and another one starts only once it is gone.
    if (smi && Date.now()-smiAt>hung) { nv.clear(); smi.kill(); }
    if (helper && pending && Date.now()-pending>hung) { helper.kill(); forget(); }
    if (!helper && Date.now()>=helperAfter) startHelper();
    if (helper) {
      if (pending) return;
      pending=Date.now();
      fresh();
      helper.stdin?.write(looked() ? "p\n" : "\n");
    } else {
      startNv();
      if (tick++%15===0) {
        const drive=windows ? (process.env.SystemDrive || "C:")+"\\" : "/";
        void statfs(drive).then(f=>{
          if (helper) return;
          noDisks();
          disk(drive,f.blocks*f.bsize,f.bfree*f.bsize);
        }).catch(()=>{});
      }
      publish();
    }
  }
  if (windows) startHelper();
  const timer=setInterval(poll,every);
  return ()=>{ stopped=true; clearInterval(timer); helper?.kill(); smi?.kill(); };
}

export function registerMonitor(server: FeatureServer) {
  const settings = server.paseo.registerSettings(display);
  // Every PC of the device shows the others with what they have chosen.
  server.lend("display", { read: async () => { const state = await settings.read(); return state.status === "ready" ? state.values : display.schema.parse({}); }, subscribe: changed => settings.subscribe(changed) });
  type Listener = (rows:Metric[])=>void;
  /** Those to send to, and whether they show all there is. */
  const listeners=new Map<Listener,boolean>();
  let seq=0, last=0;
  const host=hostname();
  const history: NonNullable<Stats["history"]>={};
  let current:Metric[]=[], enabled=false, stop:(()=>void)|undefined;
  function record(rows:Metric[]) {
    const now=Date.now();
    // Sleep or a stalled worker leaves a gap instead of joining distant samples.
    const missed=last ? Math.max(0,Math.min(limit,Math.round((now-last)/every)-1)) : 0;
    last=now;
    seq+=missed+1;
    current=rows;
    const values=new Map(rows.map(row=>[row.key,row.value]));
    for (const key of new Set([...Object.keys(history),...values.keys()])) {
      const list=[...(history[key] ?? []),...(history[key] ? Array<null>(missed).fill(null) : []),values.get(key) ?? null].slice(-limit);
      // A device absent for one sample keeps its graph; one absent for ten minutes is gone.
      if (values.has(key) || list.some(value=>value!==null)) history[key]=list;
      else delete history[key];
    }
  }
  // Collect whenever the feature is on, so the graph is already full when a phone opens it.
  function sync() {
    if (!enabled) {
      stop?.();
      stop=undefined;
      current=[];
      last=0;
      for (const key of Object.keys(history)) delete history[key];
    } else if (!stop) {
      stop=sample(rows=>{
        record(rows);
        for (const send of listeners.keys()) send(rows);
      }, ()=>[...listeners.values()].includes(true));
    }
  }
  // Open while the feature is off, so that the graphs go on by themselves once it is on again.
  server.paseo.handle(stats,({ detail },{ signal,push })=>{
    if (signal.aborted) return;
    let first=true, sending=false;
    const send:Listener=rows=>{
      if (sending || signal.aborted) return;
      sending=true;
      const data=detail ? rows : rows.filter(row=>/^(cpu|ram|gpu.*|[sved]\w+|rx|tx|disk)$/.test(row.key))
        .map(({key,value})=>({key,label:"",value}));
      // A disconnected subscriber may throw synchronously from the worker's line callback.
      const publish = async () => {
        try {
          await push({rows:data,host,seq,uptime:Math.floor(uptime()),history:first && detail ? history : undefined});
          first=false;
        } catch { /* A later sample may still reach this client. */ }
        finally { sending=false; }
      };
      void publish();
    };
    listeners.set(send,detail);
    signal.addEventListener("abort",()=>{listeners.delete(send);},{once:true});
    if(current.length) send(current);
  });
  const turn=(on:boolean)=>()=>{ enabled=on; sync(); };
  server.onEnable(turn(true));
  server.onDisable(turn(false));
  return ()=>{ listeners.clear(); turn(false)(); };
}
export const monitor: ServerFeature = { id: "monitor", register: registerMonitor };
