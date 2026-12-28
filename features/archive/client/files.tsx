import { useRpc, useWorkspaceLayout } from "../../../host/client";
import { copyText, Icon, useToast } from "../../../host/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactElement, useEffect, useImperativeHandle, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { archiveRpc, extractRpc, iniRpc } from "../../../core/shared/folders";
import { fileNameOf } from "../../../core/shared/file-types";
import { blockColors, ActionBar, ink, line, Tile, TOUCH, type } from "../../../kit/design/look";
import { Floating } from "../../../kit/design/float";
import { Rows } from "../../../kit/design/page";
import { fileSize, IconButton } from "../../../kit/design/ui";
import { useFileJob } from "../../../kit/jobs";
import { askedBy, friendlyError, withRetry } from "../../../kit/rpc-retry";
import { fileIcon } from "../../../kit/files/icons";
import { Picker } from "../../../kit/files/picker";
import { showFolders } from "../../../kit/files/show";
import type { PanelProps } from "../../../kit/viewer/registry";
import { t } from "../../../core/shared/words";

let pages=0;
/** Names a list that begins at its top each time it is opened. */
const anew=()=>"archive "+ ++pages;

export function IniPanel({theme,layout,host,tab,params:{path}}:PanelProps) {
  const read = useRpc(iniRpc);
  const query = useQuery({queryKey:["ini",host.id,path],queryFn:()=>withRetry(()=>read({path})),retry:false,gcTime:0});
  const data = query.data;
  const lines = useMemo(()=>data?.content.split(/\r\n?|\n/) ?? [],[data]);
  const c = theme.colors, size=type(theme,layout.compact);
  const [list]=useState(anew);
  useEffect(()=>tab.setTitle(fileNameOf(path)),[path]);
  return <View style={{flex:1,backgroundColor:blockColors(c).ground}}><Floating theme={theme} compact={layout.compact} list={list} head={data && <Text style={{paddingHorizontal:16,paddingTop:8,paddingBottom:14,fontSize:size.small,color:c.foregroundMuted}}>{t("{0} · Read-only{1}", data.encoding, data.truncated?t(" · First 512 KB only"):!data.content?t(" · Empty file"):"")}</Text>}>
    <Rows theme={theme} compact={layout.compact} data={data && lines} {...askedBy(query)} waiting={t("Reading config file")} empty={t("Empty file")} keyExtractor={(_,i)=>String(i)}
      row={item=><Text selectable style={{fontFamily:"monospace",fontSize:size.text,paddingVertical:2,paddingHorizontal:16,
        color:/^\s*\[/.test(item)?ink(c):/^\s*[;#]/.test(item)?c.foregroundMuted:c.foreground}}>{item || " "}</Text>}/>
  </Floating></View>;
}

type Entry = {path:string;size:number;directory:boolean};
// ZIPs may omit directory records. Generate only the visible level, which the PC has sent by name.
export function childrenOf(entries:Entry[],prefix:string) {
  const rows = new Map<string,Entry>();
  for (const entry of entries) {
    if (!entry.path.startsWith(prefix)) continue;
    const next = entry.path.indexOf("/",prefix.length);
    if (next===-1) rows.set(entry.path,entry);
    else {
      const path=entry.path.slice(0,next);
      if (!rows.has(path)) rows.set(path,{path,directory:true,size:0});
    }
  }
  const all=[...rows.values()];
  return [...all.filter(row=>row.directory),...all.filter(row=>!row.directory)];
}

function Extract({props,version,left}:{props:PanelProps;version:string;left:number}) {
  const {host,theme,params:{path},workspaceId,tab} = props;
  const workspace=useWorkspaceLayout(workspaceId);
  const queryClient=useQueryClient();
  const unpack=useRpc(extractRpc);
  const finish=useFileJob();
  const extract=useMutation({
    retry:false,mutationFn:async (to:string|undefined)=>finish(await unpack({path,version,to})),onSuccess:()=>{
      for (const key of ["folders","folders-search"]) void queryClient.invalidateQueries({queryKey:[key,host.id]});
    },
    // The file may have changed since it was listed.
    onError:()=>void queryClient.invalidateQueries({queryKey:["archive",host.id,path]}),
  });
  // Another version of the file can be unpacked as well. Why the last one could not stays to be read.
  useEffect(()=>{ if (extract.data) extract.reset(); },[version]);
  const show=()=>{
    workspace.close(tab.id);
    showFolders(workspace,extract.data);
  };
  const [picking,setPicking]=useState(false);
  const says=extract.error?friendlyError(extract.error):extract.data || (left ? t("{0} {0|item|items} not allowed on Windows will be skipped.", left.toLocaleString()) : "");
  return <>
    {picking && <Picker theme={theme} host={host.id} compact={props.layout.compact} title={t("Extract where?")} label={t("Extract here")} close={()=>setPicking(false)} onFolder={to=>extract.mutate(to)}/>}
    <ActionBar theme={theme} compact={props.layout.compact} actions={extract.data?[{icon:"FolderOpen",label:t("Open extracted folder"),tone:"accent",onPress:show}]:[
      {icon:"FolderInput",label:t("Choose folder"),disabled:extract.isPending,onPress:()=>setPicking(true)},
      {icon:"ArchiveRestore",label:extract.isPending?t("Extracting…"):t("Extract here"),disabled:extract.isPending,tone:"accent",onPress:()=>extract.mutate(undefined)}]}>
      {!!says && <Text numberOfLines={3} selectable style={{padding:8,color:extract.error?theme.colors.statusDanger:theme.colors.foregroundMuted,fontSize:type(theme,props.layout.compact).small}}>
        {says}
      </Text>}
    </ActionBar>
  </>;
}

export function ArchivePanel(props:PanelProps) {
  const {host,theme,layout:{compact},tab,params:{path},backRef} = props,toast=useToast();
  const [prefix,setPrefix]=useState("");
  const read=useRpc(archiveRpc);
  const query=useQuery({queryKey:["archive",host.id,path],queryFn:()=>withRetry(()=>read({path})),retry:false,gcTime:10000,refetchOnWindowFocus:false});
  const entries=query.data?.entries;
  useEffect(()=>setPrefix(""),[path,query.data?.version]);
  const rows=useMemo(()=>childrenOf(entries ?? [],prefix),[entries,prefix]),list=useMemo(anew,[prefix]);
  const up=()=>setPrefix(prefix.slice(0,prefix.lastIndexOf("/",prefix.length-2)+1));
  useImperativeHandle(backRef,()=>()=>{
    if (!prefix) return false;
    up();
    return true;
  },[prefix]);
  useEffect(()=>tab.setTitle(fileNameOf(path)),[path]);
  const c=theme.colors,size=type(theme,compact),muted={color:c.foregroundMuted,fontSize:size.small},folders=rows.filter(row=>row.directory).length;
  const pictured=(picture:ReactElement,folder:boolean)=>compact?<Tile colors={c} tint={folder?ink(c):undefined}>{picture}</Tile>:picture;
  const head=query.data && <View style={{...line,gap:4,paddingLeft:prefix?4:16,paddingRight:16,paddingBottom:6,minHeight:TOUCH+6}}>
      {!!prefix && <IconButton theme={theme} compact icon="ArrowUp" label={t("Parent folder")} onPress={up}/>}
      <Text style={{flex:1,color:c.foreground,fontSize:size.text,fontWeight:"600"}} numberOfLines={1} ellipsizeMode="head">{prefix.slice(0,-1) || t("Archive root")}</Text>
      <Text style={muted}>{[folders && t("{0} {0|folder|folders}", folders),rows.length>folders && t("{0} {0|file|files}", rows.length-folders)].filter(Boolean).join(" · ") || t("Empty")}</Text>
    </View>;
  return <View style={{flex:1,backgroundColor:blockColors(c).ground}}>
    <Floating theme={theme} compact={compact} list={list} head={head}>
    <Rows key={prefix} theme={theme} compact={compact} data={query.data && rows} {...askedBy(query)} waiting={t("Reading archive contents")} empty={t("Empty##2")} keyExtractor={item=>item.path}
      row={item=>({middle:true,title:fileNameOf(item.path),icon:pictured(item.directory?<Icon name="Folder" size={compact?22:18} color={ink(c)}/>:<Icon icon={fileIcon(item.path)} size={compact?22:18}/>,item.directory),
        end:item.directory?<Icon name="ChevronRight" color={c.foregroundMuted} size={18}/>:<Text style={muted}>{fileSize(item.size)}</Text>,
        onPress:()=>item.directory?setPrefix(item.path+"/"):toast.show(t("Extract to open")),
        onLongPress:()=>void copyText(fileNameOf(item.path)).then(()=>toast.show(t("Copied name")))})}/>
    </Floating>
    {props.workspaceId && query.data && <Extract props={props} version={query.data.version} left={query.data.left ?? 0}/>}
  </View>;
}
