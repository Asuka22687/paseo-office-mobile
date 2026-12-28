(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const canvas=$("drawing"), page=$("words"), overlay=$("overlay"), ctx=page.getContext("2d"), ink=overlay.getContext("2d"), plot=createPlot(canvas);
  const post = message => window.parent.postMessage(message,"*");
  const tau=2*Math.PI;
  const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
  const fmt=n=>String(Number(n.toFixed(6)));
  const themeColor=k=>getComputedStyle(document.documentElement).getPropertyValue("--"+k).trim();
  let dark=false,meta,d,ready=false,pick,firstDraw;
  let w=0,h=0,dpr=1,cx=0,cy=0,scale=1,base=0,ox=0,oy=0;
  // A layer that is off still shows the blocks placed on it; a frozen or unticked one does not.
  let enabled=[],hosts=[];
  let texts=[],dirty=true,frame=0;
  // The chip draws all shapes again for each frame. Very many words take longer than one: while fingers move them they are
  // moved as they are, and written again this often (ms), and once the fingers rest.
  // Those that wait just outside are written too, so that none is missing at the edge until then.
  const MANY=600, AGAIN=90, OUTSIDE=96;
  let margin=0,written=0,moved=false,rest=0,last=null;
  let measuring=false,faces=true,selections=[],preview=null,result=null;
  // The converter keeps the names of units and of what it left out in English, some with a name of the drawing in them.
  const said=name=>{
    const [,front,end]=/^(.+?)( ?\(.+\))$/.exec(name)??[], [,head,inside]=/^(.+?\()(.+)\)$/.exec(name)??[];
    return WORDS[name] ?? (WORDS["{0}"+end] ? tr("{0}"+end,tr(front)) : WORDS[head+"{0})"] ? tr(head+"{0})",inside) : name);
  };
  const unit=()=>meta.units.code ? meta.units.label : tr("Drawing units");
  const visible=(kind,i)=>enabled[d[kind+"Layer"][i]] && hosts[d[kind+"Host"][i]];
  const world=p=>({x:cx+(p.x-w/2)/scale,y:cy-(p.y-h/2)/scale});
  const screen=p=>({x:w/2+(p.x-cx)*scale,y:h/2-(p.y-cy)*scale});
  function invalidate(redraw=false) {
    dirty ||= redraw;
    if(!frame) frame=requestAnimationFrame(render);
  }
  function fit() {
    const {min,max}=meta.extents;
    cx=ox; cy=oy;
    const sx=max[0]-min[0], sy=max[1]-min[1];
    // A low window has no room for the whole margin.
    base=scale=Math.max(1e-12,Math.min(sx?Math.max(w-36,w/2)/sx:Infinity,sy?Math.max(h-80,h/2)/sy:Infinity));
    if(!Number.isFinite(base)) base=scale=1;
    invalidate(true);
  }
  function size(one,more) {
    const width=Math.round((w+2*more)*dpr), height=Math.round((h+2*more)*dpr);
    if(one.width!==width) one.width=width;
    if(one.height!==height) one.height=height;
    Object.assign(one.style,{left:-more+"px",top:-more+"px",width:w+2*more+"px",height:h+2*more+"px"});
  }
  function resize() {
    w=$("stage").clientWidth; h=$("stage").clientHeight;
    if(!w || !h) return;
    dpr=Math.min(window.devicePixelRatio||1, 3, 4096/w,4096/h);
    size(canvas,0); size(page,margin);
    if(ready && (!base || (scale===base && cx===ox && cy===oy))) fit();
    invalidate(true);
  }
  function zoom(factor,to={x:w/2,y:h/2},from=to) {
    const before=world(from);
    scale=clamp(scale*factor,base/32,base*1e7);
    const after=world(to);
    cx+=before.x-after.x; cy+=before.y-after.y;
    moved=true;
    invalidate();
  }
  // One tone for each colour of the drawing that can be read on this background.
  const palette=new Map();
  function tone(rgb) {
    let value=palette.get(rgb);
    if(!value) palette.set(rgb,value=readable(rgb).map(Math.round));
    return value;
  }
  function readable(rgb) {
    if(rgb&0x1000000) return dark?[229,235,243]:[35,51,73];
    const channels=[rgb>>16&255,rgb>>8&255,rgb&255];
    const l=channels[0]*.21+channels[1]*.72+channels[2]*.07;
    if(dark && l<98) return channels.map(c=>c+(255-c)*(105-l)/180);
    return !dark && l>148 ? channels.map(c=>c*138/l) : channels;
  }

  // What is picked is marked over the drawing. Rebase coordinates before Path2D narrows them
  // to floats. Picking and dimensions always use the original doubles.
  function trace(path,kind,i) {
    if(kind==="line") {
      const a=d.lineGeom,k=i*4;
      path.moveTo(a[k]-ox,a[k+1]-oy); path.lineTo(a[k+2]-ox,a[k+3]-oy);
    } else if(kind==="arc") {
      const a=d.arcGeom,k=i*5,x=a[k]-ox,y=a[k+1]-oy,r=a[k+2];
      path.moveTo(x+r*Math.cos(a[k+3]),y+r*Math.sin(a[k+3]));
      path.arc(x,y,r,a[k+3],a[k+4]);
    } else if(kind==="path") {
      const from=2*d.pathStart[i], points=d.pathPts;
      path.moveTo(points[from]-ox,points[from+1]-oy);
      for(let j=from+2;j<2*d.pathStart[i+1];j+=2) path.lineTo(points[j]-ox,points[j+1]-oy);
      if(d.pathFlags[i]) path.closePath();
    }
  }
  function buildScene() {
    texts=[];
    plot.show({d,visible,tone,ox,oy,again:()=>invalidate(true)});
    const decoder=new TextDecoder();
    ctx.font=FONT;
    for(let i=0;i<d.textAlign.length;i++) {
      if(!visible("text",i)) continue;
      const content=decoder.decode(d.textBytes.subarray(d.textOffsets[i],d.textOffsets[i+1]));
      const k=i*7, a=d.textGeom, align=d.textAlign[i], fit=(align>>4)&3;
      const lines=content.split("\n").flatMap(line=>a[k+5]>0&&!fit ? wrap(line,a[k+5]*74/(a[k+2]*a[k+4])) : [line]);
      const lineHeight=160*a[k+6], block=74+(lines.length-1)*lineHeight;
      const offset=[0,74-block,74-block/2,74][(align>>2)&3];
      texts.push({i,lines,lineHeight,offset,align:["left","center","right"][align&3]||"left",fit,flip:align&64?-1:1});
    }
  }
  // This font is wider than most of a drawing's own, so a line may run over its column a little.
  function wrap(line,width) {
    const rows=[""];
    for(const word of line.match(/[\u2e80-\uffdc]|[^\s\u2e80-\uffdc]+|\s+/g)||[]) {
      if(rows.at(-1).trim() && word.trim() && ctx.measureText(rows.at(-1)+word).width>width*1.2) rows.push(word);
      else rows[rows.length-1]+=word;
    }
    return rows;
  }
  const FONT="100px system-ui, sans-serif";
  function transform(c) {
    c.translate(w/2+(ox-cx)*scale,h/2-(oy-cy)*scale);
    c.scale(scale,-scale);
  }
  function write() {
    ctx.setTransform(1,0,0,1,0,0); ctx.clearRect(0,0,page.width,page.height);
    ctx.setTransform(dpr,0,0,dpr,margin*dpr,margin*dpr);
    const seen=(x,y,reach)=>Math.abs(x-cx)<=reach+(w/2+2)/scale && Math.abs(y-cy)<=reach+(h/2+2)/scale;
    written=0; last={cx,cy,scale,at:performance.now()};
    page.style.transform="";
    ctx.save();
    ctx.font=FONT;
    for(const text of texts) {
      const {i,lines,lineHeight,offset,align,fit,flip}=text;
      const k=i*7, a=d.textGeom, height=a[k+2]*scale;
      if(height<1.5) continue;
      text.reach ??= a[k+5]+a[k+2]*(lines.length*2*a[k+6]+Math.max(...lines.map(line=>line.length))*2*a[k+4]);
      if(!seen(a[k],a[k+1],text.reach+margin/scale)) continue;
      if(seen(a[k],a[k+1],text.reach)) written++;
      ctx.save(); ctx.translate(w/2+(a[k]-cx)*scale,h/2-(a[k+1]-cy)*scale); ctx.rotate(-a[k+3]);
      ctx.fillStyle=`rgb(${tone(d.textColor[i])})`; ctx.textAlign=align;
      let sx=height*a[k+4]/74;
      if(fit && a[k+5]>0) {
        if(!text.width) text.width=Math.max(1,ctx.measureText(lines[0]).width);
        sx=a[k+5]*scale/text.width;
      }
      ctx.scale(sx,flip*(fit===2?sx:height/74));
      for(let j=0;j<lines.length;j++) ctx.fillText(lines[j],0,offset+j*lineHeight);
      ctx.restore();
    }
    ctx.restore();
    const more=written>MANY ? OUTSIDE : 0;
    if(more!==margin) { size(page,margin=more); write(); }
  }
  function scaleBar() {
    const exp=10**Math.floor(Math.log10(120/scale));
    const len=([5,2].find(n=>n*exp*scale<=120)||1)*exp;
    $("scale").style.width=len*scale+"px";
    $("scale").textContent=(len<1e-5?len.toExponential(0):fmt(len))+(meta.units.code?" "+unit():"");
  }

  function current(i) {
    const entry=selections[i];
    return entry?.hits[entry.at];
  }
  function stroke(a,b,color,width,dash=[]) {
    ink.save(); ink.strokeStyle=color; ink.lineWidth=width; ink.setLineDash(dash);
    ink.beginPath(); ink.moveTo(a.x,a.y); ink.lineTo(b.x,b.y); ink.stroke(); ink.restore();
  }
  function highlight(item,color,weight=4) {
    if(!item) return;
    const path=new Path2D();
    trace(path,item.kind,item.i);
    ink.save(); transform(ink); ink.lineCap="round";
    ink.strokeStyle=color;
    ink.globalAlpha=.2; ink.lineWidth=(weight+7)/scale; ink.stroke(path);
    ink.globalAlpha=1; ink.lineWidth=weight/scale; ink.stroke(path); ink.restore();
  }
  function marker(p,color,label) {
    ink.save(); ink.fillStyle=color; ink.strokeStyle="white"; ink.lineWidth=2;
    ink.beginPath(); ink.arc(p.x,p.y,5,0,tau); ink.fill(); ink.stroke();
    if(label) {
    const x=clamp(p.x+(label==="A"?-15:15),12,w-12),y=clamp(p.y+(label==="A"?-18:18),12,h-12);
      ink.beginPath(); ink.arc(x,y,10,0,tau); ink.fill();
      ink.font="bold 12px system-ui"; ink.textAlign="center"; ink.fillStyle="white";
      ink.fillText(label,x,y+4);
    }
    ink.restore();
  }
  function magnifier({pos,hits},color) {
    const r=Math.min(58,w*.19,h*.2), x=clamp(pos.x,r+6,w-r-6);
    const y=pos.y>r*2+45?pos.y-r-42:pos.y+r+48;
    ink.save(); ink.beginPath(); ink.arc(x,y,r,0,tau); ink.clip();
    ink.fillStyle=themeColor("background"); ink.fillRect(x-r,y-r,r*2,r*2);
    const factor=Math.min(3,r/26);
    ink.save(); ink.translate(x,y); ink.scale(factor,factor); ink.translate(-pos.x,-pos.y);
    ink.drawImage(canvas,0,0,w,h); ink.drawImage(page,-margin,-margin,w+2*margin,h+2*margin); highlight(hits[0],color,1.5);
    if(hits.length) {
      const p=screen(hits[0].p);
      ink.beginPath(); ink.arc(p.x,p.y,2.4,0,tau); ink.fillStyle=color; ink.fill();
      ink.strokeStyle="white"; ink.lineWidth=.9; ink.stroke();
    }
    ink.restore();
    for(const sign of [-1,1]) {
      stroke({x:x+sign*5,y},{x:x+sign*14,y},themeColor("foreground"),1);
      stroke({x,y:y+sign*5},{x,y:y+sign*14},themeColor("foreground"),1);
    }
    ink.restore(); ink.strokeStyle=hits.length?color:themeColor("muted"); ink.lineWidth=3;
    ink.beginPath(); ink.arc(x,y,r,0,tau); ink.stroke();
  }
  /** What was measured, on the line itself. */
  function amount(u,v,text) {
    ink.save();
    ink.font="600 13px system-ui"; ink.textAlign="center"; ink.textBaseline="middle";
    const wide=ink.measureText(text).width+16, x=clamp((u.x+v.x)/2,wide/2+4,w-wide/2-4), y=clamp((u.y+v.y)/2,18,h-18);
    ink.beginPath(); ink.roundRect(x-wide/2,y-12,wide,24,12); ink.fillStyle=themeColor("foreground"); ink.fill();
    ink.fillStyle=themeColor("background"); ink.fillText(text,x,y+1);
    ink.restore();
  }
  function render() {
    frame=0;
    if(!ready || !w || !h) return;
    if(dirty || moved || preview) plot.draw({cx,cy,scale,w,h,dpr});
    if(dirty || (moved && (written<=MANY || preview || performance.now()-last.at>AGAIN))) {
      write(); clearTimeout(rest);
    } else if(moved) {
      page.style.transform=`translate(${(last.cx-cx)*scale}px,${(cy-last.cy)*scale}px) scale(${scale/last.scale})`;
      clearTimeout(rest); rest=setTimeout(()=>invalidate(true),AGAIN);
    }
    dirty=moved=false;
    scaleBar();
    if(firstDraw) {firstDraw(); firstDraw=null;}
    // A second full-resolution canvas is only needed for the measuring marks.
    if(!measuring) {
      if(overlay.width) overlay.width=0;
      return;
    }
    if(overlay.width!==canvas.width) overlay.width=canvas.width;
    if(overlay.height!==canvas.height) overlay.height=canvas.height;
    ink.setTransform(dpr,0,0,dpr,0,0); ink.clearRect(0,0,w,h);
    const a=current(0), b=current(1), ca=themeColor("a"), cb=themeColor("b");
    highlight(a,ca); highlight(b,cb);
    if(result) {
      const u=screen(result.a),v=screen(result.b);
      if(result.label.includes(tr("Extension"))) stroke(v,screen(Distance.project(result.b,b.a,b.b)),cb,1.5,[4,3]);
      if(Math.abs(u.x-v.x)>3 && Math.abs(u.y-v.y)>3) {
        const corner={x:v.x,y:u.y};
        stroke(u,corner,ca,1.5,[4,3]); stroke(corner,v,cb,1.5,[4,3]);
      }
      stroke(u,v,themeColor("background"),5); stroke(u,v,themeColor("foreground"),2);
      if(Math.hypot(u.x-v.x,u.y-v.y)>30) amount(u,v,fmt(result.distance));
      marker(u,ca,"A"); marker(v,cb,"B");
    } else if(a) marker(screen(a.p),ca,"A");
    if(preview) {
      const color=a&&!b?cb:ca;
      highlight(preview.hits[0],color);
      magnifier(preview,color);
    }
  }

  function refresh(note) {
    $("app").classList.toggle("measuring",measuring);
    $("readout").hidden=!measuring;
    for(const [id,on] of [["measure",measuring],["faces",faces],["points",!faces]]) {
      $(id).setAttribute("aria-pressed",String(on));
    }
    const a=current(0), b=current(1);
    result=b ? Distance.measure(a,b,faces) : null;
    $("undo").disabled=!a;
    $("choices").hidden=!a;
    $("copy").hidden=!b;
    $("pickB").hidden=!b;
    for(const [i,{hits,at}] of selections.entries()) {
      const item=hits[at], button=i?$("pickB"):$("pickA");
      const layer=meta.layers[item.layer].name;
      button.textContent=(i?"B ":"A ")+item.title+(hits.length>1?" ↻ "+(at+1)+"/"+hits.length:" · "+layer);
      button.title=layer+(hits.length>1?tr(" · Tap for next candidate"):"");
      button.disabled=hits.length<2;
    }
    for(const [id,value] of [["dx","dx"],["dy","dy"],["length","distance"]]) {
      const text=$(id).textContent=result ? fmt(result[value]) : "—";
      // A number that goes on in a second line reads as two.
      $(id).style.fontSize=text.length>9 ? "var(--small)" : "";
    }
    $("status").textContent=note || (result ? result.label+" ("+unit()+") · A → B" : ask(a));
    invalidate();
  }
  /** What to press next. */
  const ask=first=>faces ? (first ? tr("Tap a parallel line") : tr("Tap the first line")) : first ? tr("Tap the second point") : tr("Tap first point (center for holes)");
  function clear() { selections=[]; preview=null; refresh(); }
  function cycle(i) {
    const s=selections[i];
    do {
      s.at=(s.at+1)%s.hits.length;
    } while(faces && current(1) && current(1).code===current(0).code);
    refresh();
  }
  function layerList() {
    const root=$("layers");
    root.replaceChildren();
    meta.layers.forEach((layer,i)=>{
      const row=document.createElement("label"), box=document.createElement("input");
      box.type="checkbox"; box.checked=enabled[i];
      box.onchange=()=>{
        enabled[i]=hosts[i]=box.checked;
        changed();
      };
      const name=document.createElement("span"), count=document.createElement("small");
      name.textContent=layer.name; count.textContent=tr("{0} {0|item|items}", layer.count);
      row.append(box,name,count); root.append(row);
    });
  }
  const first=l=>!l.off&&!l.frozen;
  /** What was measured stays, unless it lies on what is hidden now. */
  function changed() {
    buildScene();
    if(selections.some(entry=>entry.hits.some(x=>!visible(x.kind,x.i)))) clear();
    // A drawing without its dimensions looks like one that has none.
    const count=meta.layers.filter((l,i)=>first(l)&&!enabled[i]).length;
    $("hidden").hidden=!count;
    $("hiddenText").textContent=tr("{0} hidden", count);
  }
  function restore() {
    enabled=meta.layers.map(first);
    hosts=meta.layers.map(l=>!l.frozen);
    layerList(); changed();
  }
  $("measure").onclick=()=>{
    measuring=!measuring;
    if(measuring && ready) pick ??= Distance.makePicker(d,meta.extents,visible);
    clear();
  };
  $("faces").onclick=()=>{if(!faces){faces=true; clear();}};
  $("points").onclick=()=>{if(faces){faces=false; clear();}};
  $("undo").onclick=()=>{selections.pop(); refresh();};
  $("pickA").onclick=()=>cycle(0);
  $("pickB").onclick=()=>cycle(1);
  $("copy").onclick=()=>post({type:"copy",text:tr("{0} ({1}) A → B\nΔX {2}   ΔY {3}   Dist {4}", result.label, unit(), fmt(result.dx), fmt(result.dy), fmt(result.distance))});
  $("layerBtn").onclick=$("warning").onclick=()=>{$("shade").hidden=false;};
  $("close").onclick=()=>{$("shade").hidden=true;};
  $("shade").onclick=e=>{if(e.target===$("shade")) $("close").click();};
  $("fit").onclick=fit;
  $("restore").onclick=$("hiddenShow").onclick=restore;
  // Blocks that stand on another layer stay, so that one layer turned on then is whole.
  $("none").onclick=()=>{enabled=enabled.map(()=>false); layerList(); changed();};
  $("plus").onclick=()=>zoom(1.6);
  $("minus").onclick=()=>zoom(1/1.6);

  // A short tap commits the highlighted hit. A drag pans unless the user holds first.
  const pointers=new Map();
  let drag=null, pinch=null, felt="", tapped=null;
  /** Two taps bring the small letters under them near, and two more show all of it. */
  function tap(p) {
    const time=performance.now(), again=tapped && time-tapped.time<320 && Math.hypot(p.x-tapped.x,p.y-tapped.y)<28;
    tapped=again ? null : {...p,time};
    if(again) scale>base*1.01 ? fit() : zoom(4,p);
  }
  function point(event) {
    const rect=overlay.getBoundingClientRect();
    return {x:event.clientX-rect.left,y:event.clientY-rect.top};
  }
  function pair() {
    const [a,b]=pointers.values();
    return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};
  }
  function probe(pos) {
    const first=selections.length===1?current(0):null;
    const hits=pick(world(pos),scale,drag.radius,faces,first);
    // A finger feels that it has come upon something, and what else.
    const near=hits[0], on=near ? near.layer+near.title+near.p.x+","+near.p.y : "";
    if(near && on!==felt) post({type:"feel"});
    felt=on;
    preview={pos,hits};
    const hit=hits[0];
    $("status").textContent=hit ? (first?"B · ":"A · ")+hit.title+" · "+meta.layers[hit.layer].name+
      (hits.length>1?tr(" · {0} {0|candidate|candidates}", hits.length):"") : ask(first);
    invalidate();
  }
  // The marks lie over the picture and stay in place while that is moved.
  overlay.onpointerdown=e=>{
    if(!ready) return;
    const p=point(e);
    overlay.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId,p);
    if(pointers.size===1) {
      drag={start:p,prev:p,time:performance.now(),pan:!measuring||e.button!==0,radius:e.pointerType==="mouse"?10:23};
      if(!drag.pan) probe(p);
    } else {
      drag=null; preview=null; pinch=pair(); refresh();
    }
  };
  overlay.onpointermove=e=>{
    if(!pointers.has(e.pointerId)) return;
    const p=point(e); pointers.set(e.pointerId,p);
    if(pointers.size>=2) {
      const next=pair(); zoom(next.distance/pinch.distance,next,pinch); pinch=next;
    } else if(drag) {
      drag.far ||= Math.hypot(p.x-drag.start.x,p.y-drag.start.y)>8;
      if(!drag.pan && performance.now()-drag.time<230 && Math.hypot(p.x-drag.start.x,p.y-drag.start.y)>8) {
        drag.pan=true; preview=null; refresh();
      }
      if(drag.pan) zoom(1,p,drag.prev);
      else probe(p);
      drag.prev=p;
    }
  };
  function release(e) {
    if(!pointers.delete(e.pointerId)) return;
    if(e.type==="pointerup" && drag && !measuring && !drag.far && performance.now()-drag.time<300) tap(point(e)); else tapped=null;
    if(e.type!=="pointerup" && preview) refresh();
    if(e.type==="pointerup" && drag && !drag.pan && preview) {
      const {hits}=preview;
      if(hits.length) {
        if(selections.length===2) selections=[];
        selections.push({hits,at:0}); refresh();
      } else refresh(tr("No nearby {0}. Try zooming in", (faces?tr("line"):tr("point"))));
    }
    preview=null; drag=null; pinch=pointers.size>=2?pair():null; invalidate();
  }
  overlay.onpointerup=overlay.onpointercancel=overlay.onlostpointercapture=release;
  overlay.oncontextmenu=e=>e.preventDefault();
  overlay.addEventListener("wheel",e=>{
    e.preventDefault();
    if(ready) zoom(Math.exp(-clamp(e.deltaY,-400,400)*(e.ctrlKey ? .01 : .0018)),point(e));
  },{passive:false});
  function theme(t) {
    if(!t) return;
    palette.clear();
    dark=t.dark; document.documentElement.classList.toggle("dark",dark);
    wearTheme(t);
    if(ready) buildScene();
    invalidate(true);
  }
  function finish(bytes, displayed) {
    if(!plot.works) throw Error(tr("Drawing view (WebGL) isn't available on this device."));
    firstDraw=displayed;
    const types={u8:Uint8Array,u16:Uint16Array,u32:Uint32Array,f64:Float64Array};
    d={};
    for(const [key,{o,n,t}] of Object.entries(meta.sections)) d[key]=new types[t](bytes.buffer,o,n);
    const {min,max}=meta.extents;
    ox=(min[0]+max[0])/2; oy=(min[1]+max[1])/2;
    pick=measuring ? Distance.makePicker(d,meta.extents,visible) : null;
    $("source").textContent=meta.source.kind+" · "+(meta.units.code?unit():tr("No units"));
    $("warning").hidden=!meta.truncated&&!meta.skippedTotal;
    $("warning").textContent=meta.truncated?tr("Partially shown"):tr("{0} skipped", meta.skippedTotal);
    $("info").textContent=(meta.source.isLayout?tr("Layout (paper space)"):tr("Model space"))+" XY · "+(meta.units.code?said(meta.units.name):tr("No units, using raw coordinates"))+
      (meta.source.inLayout?tr("\n{0} layout (paper space) {0|object|objects} not shown.", meta.source.inLayout):"")+
      (meta.truncated?tr("\nPartially shown due to size limits."):"")+
      (meta.skippedTotal?tr("\nSkipped objects  {0}", Object.entries(meta.skipped).map(([k,v])=>said(k)+" "+v).join(", ")):"");
    clear(); restore(); ready=true; base=0; resize();
  }
  new ResizeObserver(resize).observe($("stage"));
  connectViewer({
    theme, show: finish,
    layers: [[$("shade"), () => $("close").click()], [$("readout"), () => $("measure").click()]],
    init(message) {
      ready=false; pick=null; firstDraw=null; meta=message.meta;
      document.documentElement.classList.toggle("compact",!!message.compact);
    },
  });
})();
