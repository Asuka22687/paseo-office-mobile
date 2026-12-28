import { useSettings, type PluginPopoverProps, type PluginSidebarItemProps } from "../../../host/client";
import { Icon, ScrollView } from "../../../host/ui";
import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { Pressable } from "../../../kit/design/press";
import { monitor, limit, display, pcView, type Field, type Stats, type Metric } from "../shared";
import { blockColors, blockOf, corner, Dots, ink, line, reachOf, TOUCH, type as sizes } from "../../../kit/design/look";
import { follow, keepLast, lastOf, usePcs, type KnownPc, type Pc } from "../../../kit/pcs";
import { useAwake } from "../../../kit/awake";
import { useInFront } from "../../../kit/inside/swipe-guard";
import { t } from "../../../core/shared/words";

type Theme = PluginPopoverProps["theme"];
type Colors = Theme["colors"];
type Value = number | null;
const digits = {fontVariant:["tabular-nums" as const]};
const percent = (v:Value) => v==null ? "—" : Math.round(v)+"%";
/** Only a PC with much to do has a color. */
const heat = (c:Colors, v:Value, calm=c.foregroundMuted) => (v??0)>=95 ? c.statusDanger : (v??0)>80 ? c.statusWarning : calm;

/** The readings of any PC, over that PC's own connection. Null while there are none to get. */
function useStats(id: string, pc: Pc | undefined, detail: boolean) {
  const [data, set] = useState<Stats | null | undefined>(() => detail ? undefined : lastOf<Stats>(id));
  const subscribe = useAwake() ? pc?.subscribe : undefined;
  useEffect(() => {
    if (!subscribe) return;
    let on = true;
    const stop = follow(onClosed => subscribe(monitor, { detail }, next => {
      if (!on) return;
      if (!detail) keepLast(id, next);
      set(prev => {
        if (!detail || next.history) return next;
        // A sample that did not come leaves its place empty, as in the PC's own history.
        const history: Stats["history"] = {}, missed = Array<null>(prev ? Math.min(limit, Math.max(0, next.seq-prev.seq-1)) : 0).fill(null);
        const values = new Map(next.rows.map(row => [row.key, row.value]));
        for (const key of new Set([...Object.keys(prev?.history ?? {}), ...values.keys()])) {
          history[key] = [...(prev?.history?.[key] ?? []), ...missed, values.get(key) ?? null].slice(-limit);
        }
        return { ...next, history };
      });
    }, { onClosed }), () => set(null));
    return () => { on = false; stop(); };
  }, [id, subscribe, detail]);
  return data;
}

/** What this device hides and folds. */
function useView() {
  const state = useSettings(pcView), latest = useRef(state);
  useLayoutEffect(() => { latest.current = state; }, [state]);
  const chosen = (from: typeof state) => from.status === "ready" ? from.values : pcView.schema.parse({});
  /** Of two quick changes Paseo refuses the second, made before the first was drawn. It is made again on top of that one. */
  async function save(change: (values: ReturnType<typeof chosen>) => Partial<ReturnType<typeof chosen>>) {
    for (let tries = 0; tries < 10; tries++) {
      const now = latest.current, values = chosen(now);
      if (!("revision" in now) || await now.save({ ...values, ...change(values) }, now.revision)) return;
      await now.reload();
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  if (state.status !== "loading") return {
    ...chosen(state),
    hide: (id: string, on: boolean) => void save(({ hidden }) => ({ hidden: [...hidden.filter(other => other !== id), ...on ? [id] : []] })),
    fold: (id: string, on: boolean) => void save(({ folded }) => ({ folded: { ...folded, [id]: on } })),
  };
}

const mark = (c:Colors, name:string) => <Icon name={name} size={14} color={c.foregroundMuted}/>;

function rate(n:Value) {
  if (n==null) return "—";
  let i=0;
  while (n>=1024 && i<3) { n/=1024; i++; }
  return n.toFixed(i && n<99.95?1:0)+" "+["B","KiB","MiB","GiB"][i]+"/s";
}

const short = (gpu:string) => gpu.replace(/^NVIDIA\s+(GeForce\s+)?/,"");

function meter(c:Colors, v:Value, normal=false) {
  return <View style={{height:6,borderRadius:corner.pill,
    overflow:"hidden",backgroundColor:blockColors(c).fill,flex:1,minWidth:16}}>
    <View style={{height:"100%",width:`${v??0}%`,minWidth:v?2:0,
      backgroundColor:normal?c.foregroundMuted:heat(c,v)}}/>
  </View>;
}

/** All PCs that measure and are not hidden. With three or more, each takes one line of bars. */
export function HostStatus({theme,host,layout,openPopover}:PluginSidebarItemProps) {
  const c=theme.colors;
  const pcs=usePcs(host.id).filter(({pc})=>pc?.features?.monitor);
  const view=useView(), open=useInFront();
  if (!view || !pcs.length) return null;
  const shown=pcs.filter(({id})=>!view.hidden.includes(id));
  return <Pressable accessibilityRole="button" accessibilityLabel={t("View PC usage details")}
    onPress={()=>openPopover(Details)} style={s=>({width:"100%",paddingHorizontal:8,paddingVertical:4,gap:10,
      borderRadius:corner.button,minHeight:28,justifyContent:"center",backgroundColor:"hovered" in s && s.hovered ? blockColors(c).fill:undefined})}>
    {shown.map(pc=><Summary key={pc.id} known={pc} theme={theme} mobile={layout.compact} brief={shown.length>2} name live={open}/>)}
    {/* Without this nothing would be left to bring them back with. */}
    {!shown.length && <Text style={{fontSize:sizes(theme).small,color:c.foregroundMuted}}>{t("Hardware monitor · {0} hidden {0|PC|PCs}", pcs.length)}</Text>}
  </Pressable>;
}

/** Without `live`, as in a phone's closed sidebar, it keeps its last reading and asks for no more. */
function Summary({known:{id:pcId,label:pcName,pc},theme,mobile,brief,name,live=true}:{known:KnownPc;theme:Theme;mobile:boolean;brief?:boolean;name?:boolean;live?:boolean}) {
  const c=theme.colors, size=sizes(theme).small, number={...digits,fontSize:size};
  const data=useStats(pcId,live?pc:undefined,false);
  const [width,resize]=useState(0);
  const [slot,measure]=useState(32);
  const enabled=display.schema.safeParse(pc?.display ?? {}).data ?? display.schema.parse({});
  const rows=data?.rows ?? [];
  const get=(k:string)=>rows.find(r=>r.key===k);
  const gpu=rows.filter(r=>r.key.startsWith("gpu")).sort((a,b)=>(b.value??-1)-(a.value??-1))[0];
  const id=gpu?.key.slice(3);
  const ram=get("s"+id) ?? get("v"+id);
  type Item=[Field,string,string,Metric|undefined];
  function strip(items:Item[]) {
    const shown=items.filter(([field,,,item])=>enabled[field] && item);
    if (!shown.length) return null;
    const cell=(width-10*(shown.length-1))/shown.length;
    // A word says more than an icon, which stands beside it only where both have room.
    const labelFits=mobile && cell>=slot+56, marked=!labelFits || cell>=slot+75;
    const meters=cell>=slot+40;
    return <View style={[line,{gap:10,overflow:"hidden"}]}>
      {shown.map(([field,symbol,label,item])=>{
        const v=item!.value, normal=symbol==="Film";
        const shade=normal ? c.foreground : heat(c,v,c.foreground);
        return <View key={field} accessibilityLabel={label+" "+percent(v)} style={[line,{gap:labelFits?4:5,flex:1}]}>
          {marked && mark(c,symbol)}
          {labelFits && <Text numberOfLines={1} style={{fontSize:size-1,color:c.foregroundMuted}}>{label}</Text>}
          {meters && meter(c,v,normal)}
          <Text numberOfLines={1} style={[number,{width:slot,textAlign:"right",color:shade}]}>{percent(v)}</Text>
        </View>;
      })}
    </View>;
  }
  const cpu:Item=["cpu","Cpu","CPU",get("cpu")], memory:Item=["ram","MemoryStick","RAM",get("ram")], busy:Item=["gpu","Gpu","GPU",gpu];
  return <View>
    <View style={{gap:6,overflow:"hidden"}} onLayout={e=>resize(e.nativeEvent.layout.width)}>
      {name && <Text numberOfLines={1} style={{color:c.foreground,fontSize:size,fontWeight:"600"}}>
        {pcName || data?.host}{data && pcName && pcName.toLowerCase()!==data.host.toLowerCase()?" · "+data.host:""}
      </Text>}
      {data===null && <Text style={{fontSize:size,color:c.foregroundMuted}}>{t("Reconnecting…")}</Text>}
      {brief ? strip([cpu,memory,busy]) : strip([cpu,memory,["disk","HardDrive",t("Disk"),get("disk")]])}
      {!brief && gpu && strip([busy,["memory","Microchip",ram?.key.startsWith("s")?t("Share"):"VRAM",ram],["encoder","Film",t("Encode"),get("e"+id)]])}
      {!brief && gpu && strip([["decoder","Film",t("Decode"),get("d"+id)]])}
      {!brief && data && enabled.network && <View style={[line,{gap:6}]}>
        {[["ArrowDown","rx"],["ArrowUp","tx"]].map(([symbol,key])=><Fragment key={key}>
          {mark(c,symbol)}
          <Text style={[number,{flex:1,color:c.foreground}]}>{rate(get(key)?.value??null)}</Text>
        </Fragment>)}
      </View>}
    </View>
    {/* The web rounds what it measures, down too, and one pixel less would cut the text. */}
    <Text accessible={false} style={[number,{position:"absolute",opacity:0}]}
      onLayout={e=>measure(Math.ceil(e.nativeEvent.layout.width)+1)}>100%</Text>
  </View>;
}

// Keep one native bar per sample. Stable sample keys let React reuse 299 bars on each tick.
const Bar=memo(function Bar({v,color,tall}:{v:Value;color:string;tall:number}) {
  return <View style={{flex:1,height:v==null?0:Math.max(1,tall*v/100),backgroundColor:color}}/>;
});

export function Graph({list,seq,color,rate,tall=18}:{list:Value[];seq:number;color:string;rate?:boolean;tall?:number}) {
  const peak=rate?Math.max(1,...list.map(n=>n??0)):100;
  return <View style={{flexDirection:"row",alignItems:"flex-end",height:tall,opacity:0.75}}>
    {list.length<limit && <View style={{flex:limit-list.length}}/>}
    {list.map((v,i)=><Bar key={seq-list.length+i} v={v==null?null:v*100/peak} color={color} tall={tall}/>)}
  </View>;
}

// The phone sheet keeps the height it measures first. Mount Paseo's own ScrollView before the data
// arrives, with room for the readings, or the sheet stays as short as the loading text.
export function Details({host,theme,layout:{compact}}:PluginPopoverProps) {
  const pcs=usePcs(host.id), view=useView(), c=theme.colors;
  const shown=pcs.filter(({id})=>!view?.hidden.includes(id)), hidden=pcs.filter(pc=>!shown.includes(pc));
  const block={gap:10,paddingHorizontal:compact?14:10,paddingVertical:4};
  return <ScrollView style={{minWidth:240,backgroundColor:compact?c.surface0:c.surface1,...(!compact && {maxHeight:520})}}
    contentContainerStyle={{paddingVertical:8,paddingHorizontal:blockOf(compact).edge,...(compact && {minHeight:420})}}>
    {view && shown.map((pc,at)=>{
      // Three PCs with all their graphs are thousands of bars. Unless chosen otherwise, only the PC at hand is open then.
      const folded=view.folded[pc.id] ?? (shown.length>2 && pc.id!==host.id);
      return <View key={pc.id} style={block}>
        {at>0 && <Dots colors={c}/>}
        <PcBlock known={pc} theme={theme} compact={compact} folded={folded} alone={pcs.length===1}
          onFold={()=>view.fold(pc.id,!folded)} onHide={()=>view.hide(pc.id,true)}/>
      </View>;
    })}
    {view && hidden.length>0 && <View style={block}>
      <Dots colors={c}/>
      <Text style={{fontSize:sizes(theme).small,fontWeight:"600",color:c.foregroundMuted}}>{t("Hidden PCs")}</Text>
      {hidden.map(({id,label})=><Pressable key={id} accessibilityRole="button" accessibilityLabel={t("Show {0}", label)}
        onPress={()=>view.hide(id,false)} style={({pressed})=>({...line,gap:6,minHeight:compact?TOUCH:30,borderRadius:corner.button,backgroundColor:pressed?blockColors(c).fill:undefined})}>
        {mark(c,"Monitor")}
        <Text numberOfLines={1} style={{flex:1,fontSize:sizes(theme,compact).text,color:c.foreground}}>{label}</Text>
        {mark(c,"Eye")}
        <Text style={{fontSize:sizes(theme).small,color:c.foregroundMuted}}>{t("Show")}</Text>
      </Pressable>)}
    </View>}
  </ScrollView>;
}

type Block = { known:KnownPc; theme:Theme; compact:boolean; folded:boolean; alone:boolean; onFold():void; onHide():void };

/** Why a PC has nothing to show. */
function absent({status,pc}:KnownPc) {
  if (status!=="online") return status==="connecting" ? t("Connecting") : t("Offline");
  if (!pc) return t("Install or update Paseo Office");
  if (pc.features && !pc.features.monitor) return t("Monitor off");
}

function PcBlock(props:Block) {
  const {known,folded,compact,theme}=props, why=absent(known);
  if (why) return <Header {...props} note={why}/>;
  if (!folded) return <Readings {...props}/>;
  return <><Header {...props} canFold/><Summary known={known} theme={theme} mobile={compact}/></>;
}

/** The PC's name. A tap folds it, the eye hides it; a single PC has neither. */
function Header({known,theme,compact,folded,alone,onFold,onHide,note,canFold}:Block & {note?:string;canFold?:boolean}) {
  const c=theme.colors, folds=!!canFold && !alone;
  return <View style={[line,{gap:4}]}>
    <Pressable disabled={!folds} accessibilityRole={folds?"button":undefined} accessibilityLabel={folds?known.label+(folded?t(" expand"):t(" collapse")):undefined}
      onPress={onFold} style={{...line,flex:1,gap:compact?8:6,minHeight:alone?undefined:compact?TOUCH:30,borderRadius:corner.button}}>
      {mark(c,"Monitor")}
      <Text numberOfLines={1} style={{flexShrink:1,color:c.foreground,fontSize:sizes(theme,compact).title,fontWeight:"600"}}>{known.label}</Text>
      <Text numberOfLines={1} style={{flex:1,fontSize:sizes(theme).small,color:c.foregroundMuted}}>{note}</Text>
      {folds && mark(c,folded?"ChevronRight":"ChevronDown")}
    </Pressable>
    {/* In line with the readings on the right, and still wide enough for a finger. */}
    {!alone && <Pressable accessibilityRole="button" accessibilityLabel={t("Hide {0}", known.label)} onPress={onHide}
      hitSlop={reachOf(compact)} style={{width:compact?TOUCH+4:28,height:compact?TOUCH:30,alignItems:"flex-end",justifyContent:"center"}}>
      {mark(c,"EyeOff")}
    </Pressable>}
  </View>;
}

const elapsed = (seconds:number) => {
  const h=Math.floor(seconds/3600), m=Math.floor(seconds/60)%60;
  return h>=24 ? t("{0}d {1}h", Math.floor(h/24), h%24) : h ? t("{0}h {1}m", h, m) : t("{0}m", m);
};

function Readings(props:Block) {
  const {known,theme,compact}=props, c=theme.colors, size=sizes(theme,compact);
  const data=useStats(known.id,known.pc,true);
  const muted={fontSize:size.small,color:c.foregroundMuted};
  if (!data) return <><Header {...props} canFold/><Text style={muted}>{data===null?t("Reconnecting…"):t("Loading…")}</Text></>;
  const get=(key:string)=>data.rows.find(row=>row.key===key)?.value??null;
  const cards=data.rows.filter(row=>row.key.startsWith("gpu")), disks=data.rows.filter(row=>row.key.endsWith("\\") || row.key==="/");
  const graphs=data.rows.filter(({key})=>/^(cpu|ram|gpu|[sv]\w)/.test(key));
  const tiles=[
    ...data.rows.filter(row=>row.rate).map(row=>({key:row.key,rate:true,name:row.label,value:rate(row.value),icon:row.key==="rx"?"ArrowDown":"ArrowUp"})),
    ...cards.map(({key,label})=>({key:"e"+key.slice(3),rate:false,name:cards.length>1?t("{0} enc/dec", short(label)):t("Enc/Dec"),icon:"",value:percent(get("e"+key.slice(3)))+" · "+percent(get("d"+key.slice(3)))})),
  ];
  return <>
    <Header {...props} canFold note={t("Up {0} · Last 10 min", elapsed(data.uptime))}/>
    {graphs.map(({key,label,value,detail})=>{
      const gpu=key.startsWith("gpu"), name=gpu?"GPU":label, about=[gpu && short(label),detail].filter(Boolean).join(" · ");
      return <View key={key} accessible accessibilityLabel={name+" "+percent(value)+(about?", "+about:"")} style={{gap:4}}>
        <View style={[line,{gap:8}]}>
          <Text style={{fontSize:size.text,fontWeight:"600",color:c.foreground}}>{name}</Text>
          <Text numberOfLines={1} style={[muted,{flex:1}]}>{about}</Text>
          <Text style={[digits,{fontSize:size.large,fontWeight:"600",color:heat(c,value,c.foreground)}]}>{percent(value)}</Text>
        </View>
        <View style={{borderRadius:corner.button,overflow:"hidden",backgroundColor:blockColors(c).fill}}>
          <Graph list={data.history?.[key]??[]} seq={data.seq} color={heat(c,value)} tall={compact?40:18}/>
        </View>
      </View>;
    })}
    {/* As wide as a rate is long: with large letters two stand side by side, not three. */}
    {tiles.length>0 && <View style={{flexDirection:"row",flexWrap:"wrap",gap:8}}>
      {tiles.map(({key,name,value,icon,rate})=><View key={key} accessible accessibilityLabel={name+" "+value}
        style={{flexGrow:1,flexBasis:size.text*6.6,gap:2,paddingHorizontal:10,paddingVertical:8,borderRadius:corner.button,backgroundColor:blockColors(c).fill}}>
        <View style={[line,{gap:4}]}>{!!icon && mark(c,icon)}<Text numberOfLines={1} style={[muted,{flexShrink:1}]}>{name}</Text></View>
        <Text numberOfLines={1} style={[digits,{fontSize:size.text,fontWeight:"600",color:c.foreground}]}>{value}</Text>
        <Graph list={data.history?.[key]??[]} seq={data.seq} rate={rate} color={rate?ink(c):c.foregroundMuted}/>
      </View>)}
    </View>}
    {disks.map(({key,value,detail,free})=><View key={key} accessible accessibilityLabel={t("Disk {0} {1} used, {2}", key, percent(value), detail)} style={[line,{gap:10}]}>
      <Text style={{minWidth:24,fontSize:size.text,fontWeight:"600",color:c.foreground}}>{key.replace("\\","")}</Text>
      {meter(c,value)}
      <Text style={[digits,muted]}>{free?t("{0} free / {1}", free, detail?.split(" / ")[1]):detail}</Text>
    </View>)}
  </>;
}
