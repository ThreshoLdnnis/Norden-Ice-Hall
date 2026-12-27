// Numerical flight and visibility audit for the assembled arena.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const read = name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
const html=read('Norden-Ice-Hall.html');
const map=JSON.parse(html.match(/<script type="importmap">(.+?)<\/script>/)[1]);
assert.ok(map.imports.three.startsWith('data:text/javascript;base64,'));
const THREE=await import(map.imports.three);
assert.equal(THREE.REVISION,'170');
const js=read('arena.js').replaceAll('\r\n','\n');
// Only the camera and arena constructors are needed. Simulate the drawing
// context for markings, without requiring a browser or a headless GL driver.
const ctx = new Proxy({
  measureText: t => ({ width:t.length * 50, actualBoundingBoxAscent:40, actualBoundingBoxDescent:15 })
}, {get: (obj,k)=>obj[k] ?? (()=>{})});
const document = {
  querySelector:()=>({}), body:{},
  createElement:()=>({getContext:()=>ctx})
};
const core=js.slice(0,js.indexOf('function buildWorld(')).replace('let THREE;', '');
const {screen,ease,push,turn,sectionView,seatView,seatFlight,overview,orbitFlight,fromOrbit,buildSeating,buildBowl,uni,setCamera} =
  new Function('THREE','document','matchMedia','devicePixelRatio',core+
  '\nreturn {screen,ease,push,turn,sectionView,seatView,seatFlight,overview,orbitFlight,fromOrbit,buildSeating,buildBowl,uni,setCamera}')(THREE,document,()=>null,1);
const scene=new THREE.Scene(), arena=buildSeating(scene,uni);
buildBowl(scene,uni,arena,{width:2048,height:1360});
const {blocks}=arena;
const seats=blocks.flatMap(b=>b.seats);
assert.equal(blocks.length,84);
assert.equal(seats.length,11580);
assert.equal(new Set(seats.map(s=>s.id)).size,seats.length);
assert.equal(seats.filter(s=>s.free).length,7719);
const club=blocks.find(b=>b.number===205), upper=blocks.find(b=>b.number===305);
assert.deepEqual([club.free,club.price,upper.free,upper.price],[88,205,242,49]);
const chosen=club.seats.find(s=>s.row===5&&s.num===13);
assert.deepEqual([chosen.free,chosen.price],[true,205]);
console.log('Sections, inventory and price checks passed.');
const V=THREE.Vector3;
const size=2;
const key=(x,y,z)=> x*65536 + y*256 + z;
const cell=x=>Math.floor(x/size);
const grid=new Map();
const margin=.095;
function add(bounds,obj) {
  const {min,max}=bounds;
  const gap=margin+.00001;
  for(let x=cell(min.x-gap);x<=cell(max.x+gap);x++)
   for(let y=cell(min.y-gap);y<=cell(max.y+gap);y++)
    for(let z=cell(min.z-gap);z<=cell(max.z+gap);z++) {
      const k=key(x,y,z);
      if(!grid.has(k))grid.set(k,[]);
      grid.get(k).push(obj);
    }
}
for (const obj of scene.children) {
  const g=obj.geometry;
  if(g.instanceCount || g.instanceCount===0 || obj.name==='Ice')continue;
  const {position,surface}=g.attributes;
  const a=g.index.array;
  for(let j=0;j<a.length;j+=3) {
    const tri=new THREE.Triangle(...[0,1,2].map(k=>new V().fromBufferAttribute(position,a[j+k])));
    const bb=new THREE.Box3().setFromPoints([tri.a,tri.b,tri.c]);
    const kind=surface.getX(a[j]);
    let name;
    if(obj.name.startsWith('Bowl')) {
      name=['wall','walkway','board','trim','goal','post','rail','white','amber','cream','lounge','exterior','coping'][kind];
      if(name==='wall'&&bb.max.y>10&&bb.min.y>10&&bb.min.y<10.5)name='soffit';
    } else if(obj.name.startsWith('Rink'))name=kind?'net':'glass';
    else if(obj.name.startsWith('Terraces'))name=['terrace','steps','portal','rear'][kind];
    else name='lights';
    add(bb,{bb,name,tri});
  }
}
for(const b of blocks)for(const s of b.seats){
  const bb=new THREE.Box3(new V(s.x-.342,s.y,s.z-.342),new V(s.x+.342,s.y+.916,s.z+.342));
  add(bb,{bb,name:'chair',s});
}
const hit=new V(), ray=new THREE.Ray(), nearPoint=new V(), localRay=new THREE.Ray();
// Includes padded chairs' arms, shell and legs. Deliberately conservative.
const backBox = new THREE.Box3(new V(-.211,.402,.08),new V(.211,.916,.263));
const seatBox = new THREE.Box3(new V(-.228,0,-.22),new V(.228,.61,.213));
const tmp=new V(), dir=new V();
function seatPoint(v,s,position){
  const x=v.x-(position?s.x:0), z=v.z-(position?s.z:0);
  return (position?tmp:dir).set(x*s.nz-z*s.nx,v.y-(position?s.y:0),x*s.nx+z*s.nz);
}
function intersects(what,src,dest,sight,events,nearMisses) {
  const {bb:{min,max},name,tri,s}=what;
  const room=sight?0:margin;
  if((src.x>max.x+room&&dest.x>max.x+room)||(src.x<min.x-room&&dest.x<min.x-room)||
     (src.z>max.z+room&&dest.z>max.z+room)||(src.z<min.z-room&&dest.z<min.z-room)||
     (src.y>max.y+room&&dest.y>max.y+room)||(src.y<min.y-room&&dest.y<min.y-room))return;
  if (sight && (name==='glass'||name==='net'))return;
  const d=src.distanceToSquared(dest);
  if(s){
    localRay.set(seatPoint(src,s,true),seatPoint(ray.direction,s,false));
    if((localRay.intersectBox(backBox,hit)&&hit.distanceToSquared(tmp)<=d)||
       (localRay.intersectBox(seatBox,hit)&&hit.distanceToSquared(tmp)<=d)){
      events.add(name);
    }
    if(!sight&&(backBox.distanceToPoint(tmp)<room || seatBox.distanceToPoint(tmp)<room))nearMisses.add(name);
  }else{
    if(ray.intersectTriangle(tri.a,tri.b,tri.c,false,hit)&&hit.distanceToSquared(src)<=d)events.add(name);
    if(!sight&&tri.closestPointToPoint(src,nearPoint).distanceToSquared(src)<room*room)nearMisses.add(name);
  }
}
function trace(a,b,sight,events,nearMisses) {
  if(a.y>19.6&&b.y>19.6)return;
  ray.origin.copy(a);
  ray.direction.subVectors(b,a).normalize();
  const x0=cell(Math.min(a.x,b.x)),x1=cell(Math.max(a.x,b.x));
  const y0=cell(Math.min(a.y,b.y)),y1=cell(Math.max(a.y,b.y));
  const z0=cell(Math.min(a.z,b.z)),z1=cell(Math.max(a.z,b.z));
  for(let x=x0;x<=x1;x++)for(let y=y0;y<=y1;y++)for(let z=z0;z<=z1;z++){
    const cells=grid.get(key(x,y,z));
    if(cells)for(const obj of cells)intersects(obj,a,b,sight,events,nearMisses);
  }
}
function tally(name) {
  let paths=0, problems=0, freeProblems=0, nearby=0, eventsByType={},nearsByType={}, examples=[];
  return {
    test(id,curve,steps,sight=false) {
      const events=new Set(),nearMisses=new Set();
      paths++;
      let a=curve(0),firstHit;
      for(let i=1;i<=steps;i++){
        const b=curve(i/steps);
        trace(a,b,sight,events,nearMisses);
        if(!firstHit&&events.size)firstHit=[i/steps,Array.from(events)];
        a=b;
      }
      if(events.size){
        problems++;
        if(id[3])freeProblems++;
        if(examples.length<4)examples.push({id,firstHit});
        for(const k of events) eventsByType[k]=(eventsByType[k]||0)+1;
      }
      if(nearMisses.size) {
        nearby++;
        for(const k of nearMisses)nearsByType[k]=(nearsByType[k]||0)+1;
      }
    },
    print(){
      console.log(JSON.stringify({name,paths,problems,freeProblems,eventsByType,nearby,nearsByType,examples}));
      // A real glazing post can coincide with the ray to dead center.
      if(!name.startsWith('sight'))assert.equal(problems,0,'Camera collision on '+name);
      else assert.ok(Object.keys(eventsByType).every(k=>k==='post'));
    }
  };
}
const sz=screen(Number(process.argv[2]) || 1440, Number(process.argv[3]) || 946);
for (const [w,h] of [[320,568],[1440,946],[390,844],[360,800],[375,812],[320,740],[320,920],[320,1120]]) {
  const viewport=screen(w,h), cam=new THREE.PerspectiveCamera();
  let edges=0,off=0,freeOff=0;
  for(const b of blocks) {
    setCamera(cam,fromOrbit(sectionView(b,viewport)),viewport);
    for (const s of b.seats) {
      const pt=new V(s.x+s.nx*.15,s.y+.66,s.z+s.nz*.15).project(cam);
      edges=Math.max(edges,Math.abs(pt.x));
      if(Math.abs(pt.x)>1){off++; if(s.free) freeOff++}
    }
  }
  console.log(JSON.stringify({viewport:[w,h],off,freeOff,edges}));
  assert.equal(off,0);
}
for(const view of [sz,screen(375,812)]) {
  const o=overview(view), audit=tally(view.tall?'upright':'landscape');
  for(const b of blocks) {
    const q=sectionView(b,view);
    audit.test(b.number,t=>orbitFlight(o,q,ease(t)).pos,320);
  }
  audit.print();
}
const cross=tally('cross-section');
for(const a of blocks)for(const b of blocks){
  if(a===b)continue;
  const x=sectionView(a,sz),y=sectionView(b,sz);
  cross.test([a.number,b.number],t=>orbitFlight(x,y,ease(t),true).pos,120);
}
cross.print();
for(let tier=0;tier<3;tier++){
  const audit=tally('seat '+tier), visibility=tally('sight '+tier);
  for(const b of blocks.filter(b=>b.tier===tier)) {
    const o=sectionView(b,sz),look={x:0,y:0};
    for(const s of b.seats) {
      const eye=seatView(s,sz),id=[b.number,s.row,s.num,s.free];
      audit.test(id,t=>seatFlight(o,eye,t,look).pos,200);
      visibility.test(id,t=>eye.pos.clone().multiplyScalar(1-t),40,true);
    }
  }
  audit.print();
  visibility.print();
}
