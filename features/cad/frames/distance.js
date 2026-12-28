// All positions are in model XY. Only the hit radius and ranking use CSS pixels.
const Distance = (() => {
  const tau = 2 * Math.PI;
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(x, hi));
  const length = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  function project(p, a, b) {
    const x = b.x - a.x, y = b.y - a.y;
    const t = clamp(((p.x - a.x) * x + (p.y - a.y) * y) / (x*x + y*y || 1), 0, 1);
    return { x: a.x + t*x, y: a.y + t*y };
  }
  function parallel(a,b) {
    if (a.kind !== "line" || b.kind !== "line") return false;
    const x = a.b.x-a.a.x, y = a.b.y-a.a.y, u = b.b.x-b.a.x, v = b.b.y-b.a.y;
    const scale = Math.hypot(x,y)*Math.hypot(u,v);
    if (!(scale > 0)) return false;
    const cross = Math.abs(x*v-y*u);
    if (cross <= 1e-9*scale) return true;
    // Short edges at large absolute coordinates lose significant digits when
    // their endpoints are subtracted. Propagate one coordinate ulp per axis
    // into the cross product. Never merge visibly different directions.
    if (cross > 1e-5*scale) return false;
    const rounding = Number.EPSILON * (
      Math.max(Math.abs(a.a.x), Math.abs(a.b.x))*Math.abs(v) +
      Math.max(Math.abs(a.a.y), Math.abs(a.b.y))*Math.abs(u) +
      Math.max(Math.abs(b.a.x), Math.abs(b.b.x))*Math.abs(y) +
      Math.max(Math.abs(b.a.y), Math.abs(b.b.y))*Math.abs(x)
    );
    return cross <= rounding;
  }
  function measure(first, second, faces) {
    let a = first.p, b = second.p, label = tr("Point-to-point");
    if (faces && parallel(first, second)) {
      // Choose a common station so tapping at different positions along a face adds no error.
      const n = length(first.a,first.b);
      const ux = (first.b.x-first.a.x)/n, uy = (first.b.y-first.a.y)/n;
      const station = p => (p.x-first.a.x)*ux + (p.y-first.a.y)*uy;
      const s = station(second.a), t = station(second.b);
      const lo = Math.max(0, Math.min(s,t)), hi = Math.min(n, Math.max(s,t));
      const along = lo <= hi ? clamp((station(a)+station(b))/2,lo,hi) : clamp((lo+hi)/2,0,n);
      a = { x:first.a.x + ux*along, y:first.a.y + uy*along };
      const gap = (second.a.y-a.y)*ux - (second.a.x-a.x)*uy;
      b = { x:a.x - uy*gap, y:a.y + ux*gap };
      label = lo <= hi ? tr("Between lines") : tr("Between lines · Extension");
    }
    if (first.kind === "path" || second.kind === "path") label += tr(" · Approx.");
    return { a,b,label,dx:b.x-a.x,dy:b.y-a.y,distance:length(a,b) };
  }

  /** Left, bottom, right and top of one primitive. */
  function boxOf(d, kind, i) {
    if(kind==="arc") {
      const x=d.arcGeom[i*5], y=d.arcGeom[i*5+1], r=d.arcGeom[i*5+2];
      return [x-r,y-r,x+r,y+r];
    }
    const [points,from,to] = kind==="line" ? [d.lineGeom,i*2,i*2+2] : kind==="point" ? [d.pointGeom,i,i+1] :
      kind==="path" ? [d.pathPts,d.pathStart[i],d.pathStart[i+1]] :
      [d.fillPts,d.fillRingStart[d.fillStart[i]],d.fillRingStart[d.fillStart[i+1]]];
    const box=[Infinity,Infinity,-Infinity,-Infinity];
    for(let k=from*2;k<to*2;k+=2) {
      const x=points[k], y=points[k+1];
      if(x<box[0]) box[0]=x;
      if(y<box[1]) box[1]=y;
      if(x>box[2]) box[2]=x;
      if(y>box[3]) box[3]=y;
    }
    return box;
  }

  // A uniform grid bounds work on each finger move. Long edges go in a common bucket.
  function makePicker(d, box, visible) {
    const size = 64, bins = new Map(), large = [];
    const col = x => clamp(Math.floor((x-box.min[0])/(box.max[0]-box.min[0] || 1)*size),0,size-1);
    const row = y => clamp(Math.floor((y-box.min[1])/(box.max[1]-box.min[1] || 1)*size),0,size-1);
    const lines=d.lineGeom, arcs=d.arcGeom, pts=d.pathPts, points=d.pointGeom, kinds=["line","arc","path","point"];
    kinds.forEach((kind,rank)=>{
      const count=[lines.length/4,arcs.length/5,d.pathFlags.length,points.length/2][rank];
      for(let n=0;n<count;n++) {
        const code=n*4+rank, [x,y,u,v]=boxOf(d,kind,n);
        const l=col(x), r=col(u), t=row(y), b=row(v);
        if((r-l+1)*(b-t+1) > 32) { large.push(code); continue; }
        for(let j=t;j<=b;j++) for(let i=l;i<=r;i++) {
          const key=j*size+i;
          if(!bins.has(key)) bins.set(key,[]);
          bins.get(key).push(code);
        }
      }
    });

    return function pick(p, scale, radius, faces, first) {
      // The best ones, in order. A dense drawing has tens of thousands under a finger, so the others are not even kept until they are sorted.
      const delta=radius/scale, MOST=24, result=[], seen=new Set();
      function test(code) {
        if(seen.has(code)) return;
        seen.add(code);
        const i=code>>2, kind=kinds[code%4];
        if(!visible(kind,i) || (faces && (first?.code===code || kind==="point"))) return;
        const layer=d[kind+"Layer"][i], lt=d[kind+"Lt"][i];
        const item={kind,i,code,layer};
        function offer(q,title,bonus=0) {
          const px=length(p,q)*scale;
          if (px>radius) return;
          const score=px + (faces && lt ? 3 : 0) - bonus - (faces && first && parallel(first,item) ? 2 : 0);
          if(result.length===MOST && score>=result[MOST-1].score) return;
          // A shared endpoint can belong to many entities. Keep distinct faces at a corner.
          const same=faces ? -1 : result.findIndex(other=>length(other.p,q)*scale<0.01);
          if(same>=0) {
            if(result[same].score<=score) return;
            result.splice(same,1);
          }
          let at=result.length;
          while(at && result[at-1].score>score) at--;
          result.splice(at,0,{...item,p:q,title,score});
          if(result.length>MOST) result.pop();
        }
        if(kind==="line") {
          const k=i*4;
          const a=item.a={x:lines[k],y:lines[k+1]}, b=item.b={x:lines[k+2],y:lines[k+3]};
          if(!faces) {
            offer(a,tr("Endpoint"),7); offer(b,tr("Endpoint"),7);
            offer({x:(a.x+b.x)/2,y:(a.y+b.y)/2},tr("Midpoint"),5);
          }
          offer(project(p,a,b),faces?tr("Line"):tr("On line"));
        } else if(kind==="arc") {
          const k=i*5, x=arcs[k],y=arcs[k+1],r=arcs[k+2],start=arcs[k+3],end=arcs[k+4];
          const at=t=>({x:x+r*Math.cos(t),y:y+r*Math.sin(t)});
          const angle=Math.atan2(p.y-y,p.x-x);
          const full=end-start>=tau-1e-10;
          const a=at(start),b=at(end);
          if(!faces) {
            offer({x,y},tr("Center"),8);
            if(!full) { offer(a,tr("Endpoint"),7); offer(b,tr("Endpoint"),7); }
          }
          const inside=full || ((angle-start)%tau+tau)%tau<=end-start;
          offer(inside ? at(angle) : length(a,p)<length(b,p)?a:b,full?tr("Circle"):tr("Arc"));
        } else if(kind==="path") {
          const from=d.pathStart[i], to=d.pathStart[i+1];
          const at=j=>({x:pts[2*j],y:pts[2*j+1]});
          let best=Infinity, q;
          for(let j=from+1;j<to+(d.pathFlags[i]?1:0);j++) {
            const v=project(p,at(j-1),at(j===to?from:j));
            const dist=length(p,v);
            if(dist<best) { best=dist; q=v; }
          }
          if(q) offer(q,tr("Curve · Approx."));
        } else offer({x:points[2*i],y:points[2*i+1]},tr("Point"),6);
      }
      for(const code of large) test(code);
      for(let j=row(p.y-delta);j<=row(p.y+delta);j++) {
        for(let i=col(p.x-delta);i<=col(p.x+delta);i++) {
          const bin=bins.get(j*size+i);
          if(bin) for(const code of bin) test(code);
        }
      }
      return result;
    };
  }
  return { measure, makePicker, project, boxOf };
})();
