"""Headless FreeCAD reader for STEP assemblies. Emit compact binary mesh blocks.

What to read comes as arguments, <source> <output> [helpers], or after --wait as a line of JSON with the same, once there is something."""
import sys,os
sys.path.insert(0, os.path.dirname(sys.executable))
import FreeCAD as App
import Part, Import, MeshPart
SCRIPT=os.path.abspath(__file__)
LARGE=5_000_000

def mesh(shape,palette):
    """One part as (color runs, vertex count, triangle count, bytes). The palette has a color per face, or none."""
    import array,itertools
    surface=MeshPart.meshFromShape(Shape=shape,LinearDeflection=0.10,AngularDeflection=0.38,Relative=False,Segments=bool(palette))
    vertices,triangles=surface.Topology
    # Keep mesh indices in their original order. Each segment belongs to one face.
    runs=[]
    if palette and surface.countSegments()==len(palette):
        for i,rgb in enumerate(palette):
            for t in surface.getSegment(i):
                if runs and runs[-1][1]+1==t and runs[-1][2]==rgb: runs[-1][1]=t
                else: runs.append([t,t,rgb])
    flat=itertools.chain.from_iterable
    return runs,len(vertices),len(triangles),array.array('f',flat(vertices)).tobytes()+array.array('I',flat(triangles)).tobytes()

def helper():
    """Mesh one group of parts handed over by the main process, if there is any for this one."""
    import pickle
    path=sys.stdin.buffer.readline().decode('utf8').rstrip()
    if not path: return
    with open(path+".in",'rb') as f: palettes=pickle.load(f)
    group=Part.Shape()
    group.importBinary(path)
    with open(path+".out",'wb') as f: pickle.dump([mesh(*job) for job in zip(group.SubShapes,palettes,strict=True)],f)

def numbers(shape,corner):
    """All that a part consists of, its geometry and how that is joined, as text that would read the same at another place."""
    to_origin=App.Matrix()
    to_origin.move(-corner)
    part=shape.copy(False)
    part.transformShape(to_origin,True)
    return part.exportBrepToString().split()

def same(a,b):
    """Whether two parts are one and the same shape. A mirror image has the same sizes, but not the same numbers."""
    def close(x,y):
        try: return abs(float(x)-float(y))<1e-7
        except ValueError: return False
    return len(a)==len(b) and all(x==y or close(x,y) for x,y in zip(a,b))

def place_json(place):
    """Compact rigid transform: None for identity, [tx,ty,tz] for pure translation, else 12-entry 3x4 matrix."""
    m = place.Matrix.A[:12]
    if max(abs(m[i] - (1.0 if i in (0, 5, 10) else 0.0)) for i in (0, 1, 2, 4, 5, 6, 8, 9, 10)) < 1e-7:
        return None if max(abs(m[3]), abs(m[7]), abs(m[11])) < 1e-7 else [m[3], m[7], m[11]]
    return list(m)

def main(source,output,helpers="0"):
    # FreeCAD startup can remove names from __main__.
    import atexit,struct,json,pickle,subprocess
    # Meshing uses one core per process. The others start while this one reads the file, for a large one has many parts to mesh.
    crew=[]
    for _ in range(int(helpers) if os.path.getsize(source)>LARGE else 0):
        # Security software now and then lets no program start. That only costs time.
        try: crew.append(subprocess.Popen([sys.executable,"-I",SCRIPT,"--mesh"],stdin=subprocess.PIPE,creationflags=0x08000000))
        except OSError: break
        # When this one fails nobody waits for what it is meshing.
        atexit.register(crew[-1].kill)
    # Otherwise the second PART-101 would be called PART-002, as if it were another part. This is not saved.
    App.ParamGet("User parameter:BaseApp/Preferences/Document").SetBool("DuplicateLabels",True)
    # Who uses FreeCAD may have it import with links, whose places are not looked at here.
    App.ParamGet("User parameter:BaseApp/Preferences/Mod/Import").SetBool("UseLinkGroup",False)
    doc=App.newDocument("Paseo")
    # Headless Import returns (object, RGBA list) pairs, or None for plain STEP.
    appearances=Import.insert(source,doc.Name) or []
    colors={obj.Name:[rgb[:3] for rgb in rgba] for obj,rgba in appearances if rgba}
    parts,jobs,weights,kinds,blank=[],[],[],{},0
    def job_of(shape,corner,palette,faces,kind):
        """Which mesh a part has, and how far it stands from the part that was meshed: equal ones, as screws often are, share it."""
        alike,own=kinds.setdefault(kind,[]),None
        for known in alike:
            if shape.isPartner(known[0]): break
        else:
            for known in alike:
                own=own or numbers(shape,corner)
                known[3]=known[3] or numbers(*known[:2])
                if same(own,known[3]): break
            else:
                jobs.append((shape,palette))
                weights.append(faces)
                known=[shape,corner,len(jobs)-1,own]
                alike.append(known)
        return known[2],corner-known[1]
    for obj in doc.Objects:
        if obj.TypeId!='Part::Feature': continue
        shape=obj.Shape.copy(False)
        faces=0 if shape.isNull() else shape.countElement("Face")
        if not faces:
            blank+=1
            continue
        palette=colors.get(obj.Name,[])
        mixed=palette if len(palette)==faces and any(c!=palette[0] for c in palette) else []
        # FreeCAD's own names for the place among all others change from version to version.
        labels,groups,place=[obj.Label],[],obj.Placement
        parent=obj.getParentGeoFeatureGroup()
        while parent:
            labels.insert(0,parent.Label)
            groups.insert(0,parent.Name)
            place=parent.Placement.multiply(place)
            parent=parent.getParentGeoFeatureGroup()
        shape.Placement=App.Placement()
        box=shape.BoundBox
        # Only parts that agree in all of this can be equal.
        kind=(faces,shape.countElement("Edge"),shape.countElement("Vertex"),shape.Orientation,tuple(map(tuple,mixed)),
              round(box.XLength,3),round(box.YLength,3),round(box.ZLength,3))
        job,offset=job_of(shape,App.Vector(box.XMin,box.YMin,box.ZMin),mixed,faces,kind)
        parts.append((labels,groups,palette[0] if palette else None,job,place_json(place.multiply(App.Placement(offset,App.Rotation())))))
    # Deal out the heaviest parts first, each to the lightest group.
    groups=[[] for _ in range(1+len(crew))]
    for i in sorted(range(len(jobs)),key=lambda i:-weights[i]):
        min(groups,key=lambda group:sum(weights[j] for j in group)).append(i)
    running=[]
    for n,(group,process) in enumerate(zip(groups[1:],crew)):
        path=output+"."+str(n) if group else ""
        if group:
            Part.Compound([jobs[i][0] for i in group]).exportBinary(path)
            with open(path+".in",'wb') as f: pickle.dump([jobs[i][1] for i in group],f)
            running.append((path,group,process))
        # One that is gone already is told of when it is waited for.
        try:
            process.stdin.write((path+"\n").encode('utf8'))
            process.stdin.close()
        except OSError: pass
    done={i:mesh(*jobs[i]) for i in groups[0]}
    for path,group,process in running:
        # A helper that fails, for lack of memory for example, only costs time.
        if process.wait()==0:
            with open(path+".out",'rb') as f: done.update(zip(group,pickle.load(f)))
        else: done.update((i,mesh(*jobs[i])) for i in group)
    written={}
    with open(output,'wb') as out:
        for labels,within,color,job,place in parts:
            runs,vertices,triangles,data=done[job]
            if not triangles:
                blank+=1
                continue
            head=[labels,None if runs else color,place,written.get(job,runs),within]
            if job in written: vertices,triangles,data=0,0,b''
            written.setdefault(job,len(written))
            header=json.dumps(head,ensure_ascii=False).encode('utf8')
            out.write(struct.pack('<III',len(header),vertices,triangles))
            out.write(header)
            out.write(data)
        # What has nothing to show is only counted.
        out.write((struct.pack('<III',2,0,0)+b'[]')*blank)
    if not written: raise ValueError("no geometry")

if __name__=="__main__":
    if sys.argv[1]=="--mesh": helper()
    elif sys.argv[1]!="--wait": main(*sys.argv[1:])
    else:
        import json
        line=sys.stdin.buffer.readline()
        if line: main(*json.loads(line))
