// STEP inspection operates on the compact renderer buffers. No second mesh or scene graph.
// Intersect only the part identified by the ID buffer, and only on a measurement/normal tap.
function stepHit(data, meta, part, origin, dir, cut) {
  const vertex = new Uint16Array(data.buffer, data.byteOffset + meta.vertex.offset, meta.vertex.count * 6);
  const indices = new Uint16Array(data.buffer, data.byteOffset + meta.index.offset, meta.index.count);
  const low = part.display || part.bbox, [sx, sy, sz] = part.step;
  const [dx,dy,dz] = dir;
  const ox = origin[0]-low[0], oy = origin[1]-low[1], oz = origin[2]-low[2];
  let best = -Infinity, hit = null;
  for (const [start, count, offset, length] of part.ranges) {
    for (let i = offset; i+2 < offset+length; i+=3) {
      const ia = indices[i], ib = indices[i+1], ic = indices[i+2];
      if (ia >= count || ib >= count || ic >= count) continue;
      const a = (start+ia)*6, b = (start+ib)*6, c = (start+ic)*6;
      const x = vertex[a], y = vertex[a+1], z = vertex[a+2];
      const ux = (vertex[b]-x)*sx, uy = (vertex[b+1]-y)*sy, uz = (vertex[b+2]-z)*sz;
      const vx = (vertex[c]-x)*sx, vy = (vertex[c+1]-y)*sy, vz = (vertex[c+2]-z)*sz;
      const px = dy*vz-dz*vy, py = dz*vx-dx*vz, pz = dx*vy-dy*vx;
      const det = ux*px+uy*py+uz*pz;
      if (Math.abs(det) < 1e-15) continue;
      const tx = ox-x*sx, ty = oy-y*sy, tz = oz-z*sz;
      const u = (tx*px+ty*py+tz*pz)/det;
      if (u < -1e-7 || u > 1.0000001) continue;
      const qx = ty*uz-tz*uy, qy = tz*ux-tx*uz, qz = tx*uy-ty*ux;
      const v = (dx*qx+dy*qy+dz*qz)/det;
      if (v < -1e-7 || u+v > 1.0000001) continue;
      const t = (vx*qx+vy*qy+vz*qz)/det;
      if (t <= best || (cut && (origin[cut.axis]+dir[cut.axis]*t-cut.value)*cut.sign < 0)) continue;
      best = t;
      const nx = uy*vz-uz*vy, ny = uz*vx-ux*vz, nz = ux*vy-uy*vx;
      const n = -Math.sign(det)/Math.hypot(nx,ny,nz);
      hit = { point: origin.map((x,j) => x + dir[j]*t), normal: [nx*n,ny*n,nz*n] };
    }
  }
  return hit;
}

// Cache a radial direction per solid. Concentric parts get distinct fallback directions.
function stepExplode(parts, scene, amount) {
  const radius = scene.baseRadius;
  scene.radius = radius * (1 + amount);
  for (const part of parts) {
    const b = part.bbox;
    if (!part.travel) {
      const delta = scene.center.map((x,i) => (b[i]+b[i+3])/2-x);
      let length = Math.hypot(...delta);
      let travel = 0.24*radius + 0.76*length;
      if (length < radius*0.001) {
        travel = radius;
        const angle = part.id * 2.39996323;
        delta[0] = Math.cos(angle); delta[1] = Math.sin(angle); delta[2] = 0;
        length = 1;
      }
      part.travel = delta.map(x => x * travel / length);
      part.display = b.slice();
    }
    for (let k=0; k<3; k++) {
      const shift = part.travel[k]*amount;
      part.display[k] = b[k]+shift;
      part.display[k+3] = b[k+3]+shift;
    }
  }
}

function stepColor(id) {
  const angle = id * 2.39996323;
  return [0, 2.0943951, 4.1887902].map(offset => 0.62 + 0.29*Math.cos(angle + offset));
}

// A single inspection state per loaded model. Controls are bound once per load, never per frame.
function createStepInspection(api) {
  const { $, parts, scene, requestRender, selection, lightweight } = api;
  const s = { cut:null, paint:false, xray:false, ghosts:0, spread:0, nextSpread:0, box:false };
  let panel = "", mode = "distance", points = [], warning = "";
  const active = (id,on) => $(id).classList.toggle("on", !!on);
  const click = (id,fn) => { $(id).onclick = fn; };
  const axes = ["X","Y","Z"];
  const mm = v => Number(v.toFixed(2)).toString();
  const labels = xyz => xyz.map((n,i) => axes[i]+" "+mm(n)).join("   ");
  function readout() {
    const part = selection();
    if (warning) return warning;
    if (mode === "normal") return tr("Tap a face to view straight on");
    if (mode === "box") {
      const b = part ? part.bbox : scene.bbox;
      return tr("{0} overall · mm · approx.\n{1}", (part ? tr("Select") : tr("All##2")), labels(axes.map((_,i) => b[i+3]-b[i])));
    }
    if (s.nextSpread) return tr("Model is exploded. Assemble in Display to measure.");
    if (points.length < 2) return tr("Tap the {0} point", (points.length ? tr("second") : tr("first")));
    const delta = points[0].map((v,i) => Math.abs(points[1][i]-v));
    return tr("About {0} mm\n{1}", mm(Math.hypot(...delta)), labels(delta));
  }
  function sync() {
    const part = selection();
    s.overlay = !!(s.box || points.length);
    if (!s.overlay && marks.firstChild) marks.textContent = "";
    $("dock").classList.toggle("sheet", !!panel);
    $("inspect").classList.toggle("hide", !panel);
    for (const p of ["Cut","Style","Measure"]) {
      $(p.toLowerCase()+"Panel").classList.toggle("hide", p !== panel);
      active("tool"+p,p===panel || (p==="Cut" && s.cut) ||
        (p==="Style" && (s.xray || s.ghosts || s.paint || s.nextSpread)) ||
        (p==="Measure" && (s.box || points.length)));
    }
    axes.forEach((key,i) => active("cut"+key, s.cut && s.cut.axis === i));
    active("cutOff", !s.cut);
    active("cutFlip", s.cut && s.cut.sign > 0);
    $("cutSlider").disabled = $("cutFlip").disabled = !s.cut;
    if (!s.cut) $("cutReadout").textContent = tr("Pick axis");
    active("xray", s.xray);
    active("paint", s.paint);
    active("bounds", s.box);
    active("toolEdges", api.edges());
    active("ghost", part && part.ghost);
    $("ghost").disabled = !part;
    $("opaque").disabled = !s.ghosts;
    $("spread").disabled = parts.length < 2;
    $("spreadValue").textContent = Math.round(s.nextSpread*50)+"%";
    $("assemble").disabled = !s.nextSpread;
    $("styleHint").textContent = lightweight ? tr("Per-part display requires detailed STEP.") :
      s.ghosts ? tr("{0} transparent {0|part|parts} · Tap inner parts.", s.ghosts) :
      parts.length < 2 ? tr("Single part · Explode is for assemblies.") :
      part ? part.name : tr("Tap a part to make it transparent.");
    for (const id of ["distance","normal","box"]) active(id,id===mode);
    $("measureResult").textContent = readout();
    requestRender();
  }
  function clear() { points = []; warning = ""; }
  function toggle(p) {
    api.closeMenu();
    panel = panel===p ? "" : p;
    if (panel==="Measure" && mode==="box") s.box = true;
    sync();
  }
  s.close = () => { if (panel) { panel=""; sync(); } };
  s.sync = sync;
  for (const p of ["Cut","Style","Measure"]) click("tool"+p,() => toggle(p));
  /** The slider goes from one end of the model to the other, wherever its parts are now. */
  function place() {
    const { axis }=s.cut, boxes=parts.map(part => part.display || part.bbox);
    const low=Math.min(...boxes.map(b => b[axis])), high=Math.max(...boxes.map(b => b[axis+3]));
    s.cut.value=low+(high-low)*Number($("cutSlider").value)/1000;
    $("cutReadout").textContent = axes[axis]+" "+mm(s.cut.value)+" mm";
  }
  function section(axis,sign) {
    clear();
    s.cut = axis<0 ? null : { axis, sign };
    if (s.cut) place();
    api.changed(); sync();
  }
  $("cutSlider").value = "500";
  axes.forEach((key,i) => click("cut"+key,() => section(i,s.cut ? s.cut.sign : -1)));
  click("cutOff",() => section(-1));
  click("cutFlip",() => { if (s.cut) section(s.cut.axis,-s.cut.sign); });
  $("cutSlider").oninput = () => {
    if (!s.cut) return;
    place();
    if (points.length) { clear(); sync(); }
    api.changed(); requestRender();
  };
  click("paint",() => { s.paint=!s.paint; sync(); });
  click("xray",() => { s.xray=!s.xray; sync(); });
  click("ghost",() => {
    const part=selection();
    if (!part) return;
    part.ghost=!part.ghost;
    s.ghosts+=part.ghost ? 1 : -1;
    api.clearSelection(); sync();
  });
  function opaque() {
    if (s.ghosts) parts.forEach(p => p.ghost=false);
    s.ghosts=0;
  }
  click("opaque",() => { opaque(); sync(); });
  click("bounds",() => { s.box=!s.box; sync(); });
  click("styleReset",() => {
    opaque(); s.paint=s.xray=s.box=false;
    if (!api.edges()) $("toolEdges").click();
    spread(0);
  });
  $("spread").value = "0";
  function spread(value) {
    clear(); s.nextSpread=value;
    $("spread").value = String(Math.round(value*50));
    sync();
  }
  $("spread").oninput = e => {
    const value=Number(e.target.value)/50;
    if (!value || !s.nextSpread || points.length) spread(value);
    else {
      s.nextSpread=value;
      $("spreadValue").textContent=e.target.value+"%";
      requestRender();
    }
  };
  click("assemble",() => spread(0));
  s.flush = () => {
    if (s.spread===s.nextSpread) return;
    s.spread=s.nextSpread;
    stepExplode(parts,scene,s.spread);
    if (s.cut) place();
    api.refit();
  };
  for (const id of ["distance","normal","box"]) click(id,() => {
    mode=id; clear(); s.box=id==="box"; sync();
  });
  click("clearMeasure",() => { clear(); s.box=false; mode="distance"; sync(); });
  s.tap = (id,x,y) => {
    if (panel!=="Measure" || mode==="box") return false;
    if (mode==="distance" && s.nextSpread) return true;
    const hit = id>=0 && api.hit(parts[id],x,y,s.cut);
    warning = hit ? "" : tr("No face found. Zoom in and tap again.");
    if (hit && mode==="normal") { api.align(hit); s.close(); }
    else if (hit) {
      if (points.length===2) points=[];
      points.push(hit.point);
    }
    sync();
    return true;
  };
  const marks = $("marks");
  let labelled = [];
  function line(a,b,color,text) {
    const x = Math.max(44, Math.min(api.size.width-44, (a[0]+b[0])/2));
    let y = Math.max(16, Math.min(api.size.height-12,(a[1]+b[1])/2-6));
    // One number over another would read as a third.
    const step = y > api.size.height/2 ? -15 : 15;
    while (labelled.some(([u,v]) => Math.abs(u-x) < 90 && Math.abs(v-y) < 15)) y += step;
    labelled.push([x,y]);
    return '<path d="M'+a.join(" ")+'L'+b.join(" ")+'" stroke="'+color+'" stroke-width="2"/>'+
      '<text text-anchor="middle" x="'+x+'" y="'+y+'" fill="'+color+'">'+text+'</text>';
  }
  s.draw = () => {
    const { project }=api;
    let svg="";
    labelled=[];
    if (s.box) {
      const part=selection();
      const b=part ? part.display || part.bbox : scene.bbox;
      const origin=project(b);
      for (let i=0;i<3;i++) {
        const end=b.slice(0,3);
        end[i]=b[i+3];
        const dest=project(end);
        if (Math.hypot(dest[0]-origin[0], dest[1]-origin[1])>22)
          svg+=line(origin,dest,["#e5484d","#159767","#377ae7"][i],axes[i]+" "+mm(end[i]-b[i])+" mm");
      }
    }
    if (points.length===2) svg+=line(project(points[0]),project(points[1]),"var(--ink)", "≈ "+mm(Math.hypot(...points[1].map((v,i)=>v-points[0][i])))+" mm");
    for (const p of points) {
      const [x,y]=project(p);
      svg+='<circle cx="'+x+'" cy="'+y+'" r="5" fill="var(--ink)" stroke="var(--surface)" stroke-width="2"/>';
    }
    marks.innerHTML=svg;
  };
  $("actBom").classList.toggle("hide", !api.bom);
  click("actBom",() => { if (api.bom && selection()) api.bom(selection().name); });
  marks.textContent="";
  sync();
  return s;
}
