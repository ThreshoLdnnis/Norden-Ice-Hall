/* Norden Ice Hall — scene construction, HDR rendering, navigation and seat selection. */
let THREE;
const $ = selector => document.querySelector(selector);
const body = document.body, canvas = $('#gl');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const mix = (a, b, t) => a + (b - a) * t;
const rad = Math.PI / 180, tau = 2 * Math.PI;
const smooth = x => (x = clamp(x), x * x * (3 - 2 * x));
const wrap = a => (a % tau + tau) % tau;
const short = a => wrap(a + Math.PI) - Math.PI;
const tiers = ['Lower Tier','Club Level','Upper Tier'];
const perks = ['Rinkside rows, near the glass','Padded seats, lounge access','Full rink view, bar on level'];
const uni = {
  uHover:{value:new Float32Array(84)}, uChosen:{value:-1}, uSelection:{value:0},
  uSeat:{value:-1}, uInside:{value:0}
};

const lightGLSL = `
  const vec3 pink = vec3(.768151,.296138,.391572);
  float hash21(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * vec3(.1031,.1030,.0973));
    p3 += dot(p3,p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  vec3 lightAt(vec3 p,vec3 n) {
    vec2 middle = clamp(p.xz,vec2(-15.,-6.6),vec2(15.,6.6));
    vec2 delta = p.xz-middle;
    vec2 nearest = middle + delta * min(1.,7./max(length(delta),.0001));
    vec3 bounce = vec3(nearest.x,.025,nearest.y)-p;
    float d2 = max(dot(bounce,bounce),.00001);
    float up = (.62*max(n.y,0.)+.13)*(1.-.14*smoothstep(8.,17.7,p.y));
    float reflected = max(dot(n,bounce)*inversesqrt(d2),0.)*1.15*.8/(1.+d2*.0042);
    return vec3(1.,.93,.90)*up + vec3(.88,.95,1.)*reflected;
  }`;

// Fritsch–Carlson monotone cubic Hermite curves, at rest at both ends.
function motion(knots) {
  const n = knots.length / 2;
  const x = i => knots[2*i], y = i => knots[2*i+1];
  const d = Array.from({length:n-1},(_,i) => (y(i+1)-y(i))/(x(i+1)-x(i)));
  const m = Array.from({length:n},(_,i) => i&&i<n-1 ? (d[i-1]+d[i])*.5 : 0);
  for(let i=0;i<n-1;i++){
    if(!d[i]) { m[i]=m[i+1]=0; continue; }
    const r = Math.hypot(m[i],m[i+1])/d[i];
    if(r>3) {m[i]*=3/r; m[i+1]*=3/r}
  }
  return t => {
    if(t<=0 || t>=1) return clamp(t);
    let i=0;
    while(x(i+1)<t) ++i;
    const h=x(i+1)-x(i), f=(t-x(i))/h;
    return mix(y(i),y(i+1),smooth(f)) + h*f*(1-f)*((1-f)*m[i]-f*m[i+1]);
  };
}
const ease = motion([0,0,.12,.012,.24,.055,.34,.17,.42,.36,.50,.58,.58,.755,.67,.885,.78,.96,.89,.992,1,1]);
const push = motion([0,0,.18,.035,.33,.15,.40,.34,.47,.60,.54,.79,.62,.90,.72,.965,.85,.994,1,1]);
const turn = motion([0,0,.40,.012,.50,.11,.60,.32,.70,.60,.80,.84,.90,.97,1,1]);
const wayBack = motion([0,0,.08,.11,.17,.28,.31,.46,.45,.58,.58,.675,.75,.81,.89,.94,1,1]);

function screen(w=innerWidth,h=innerHeight) {
  return {w,h,aspect:w/h,tall:w/h<=.9,dpr:Math.min(2,devicePixelRatio||1)};
}
function overview({w,h,tall}) {
  const pivot = new THREE.Vector3(-.104,0,1.76);
  const offset = new THREE.Vector3(108.136,257.477,151.047).sub(pivot);
  const k = h<480 && !tall ? h/1000 : tall ? Math.min(w/770,h/1310) : Math.min(h/946,w/1080);
  return {
    pivot, distance:offset.length(), az:tall?.30:Math.atan2(offset.z,offset.x),
    angle:tall?57*rad:Math.asin(offset.y/offset.length()),
    fov:2*Math.atan(Math.tan(19.759*rad/2)*h/(946*k))/rad, sx:tall?.062:0, sy:tall?-.02:0
  };
}
function sectionView(b,{aspect,tall}) {
  const base = [22,25,27][b.tier];
  const height = Math.max(Math.max(6.4,b.width)/((tall?.84:.39)*aspect),[15.5,11,18][b.tier]);
  // When a portrait lens hits its 46° limit, preserve the side seats by backing up.
  const distance = tall?Math.max(base,height/(2*Math.tan(23*rad))):base;
  return {
    pivot:b.center, tier:b.tier, distance, az:Math.atan2(-b.normal.z,-b.normal.x),
    angle:[23,11,12][b.tier]*rad, fov:Math.min(46,2*Math.atan(height/(2*distance))/rad),
    sx:tall?0:.05, sy:tall?-.06:-.12
  };
}
function fromOrbit(o) {
  const {az,angle,distance} = o;
  const r=distance*Math.cos(angle);
  const pos=new THREE.Vector3(r*Math.cos(az),distance*Math.sin(angle),r*Math.sin(az)).add(o.pivot);
  return {pos, yaw:az+Math.PI,pitch:-angle, fov:o.fov,sx:o.sx,sy:o.sy};
}
function seatView(s,{tall},dx=0,dy=0) {
  const pos = new THREE.Vector3(s.x,s.y+1.04,s.z);
  return {
    pos, yaw:Math.atan2(-s.z,-s.x)+dx, pitch:-Math.atan2(pos.y,Math.hypot(s.z,s.x))*.78+dy,
    fov:tall?70:54, sx:0, sy:0
  };
}
function orbitFlight(a,b,q,cross=false) {
  const u = mix(q,smooth(q),.4);
  const d = Math.exp(mix(Math.log(a.distance),Math.log(b.distance),q));
  const sine = Math.sin(Math.PI*q);
  return fromOrbit({
    pivot:a.pivot.clone().lerp(b.pivot,q),
    distance:cross?(d-Math.max(0,d-27)*sine*sine)*(1-.18*sine):d,
    az:a.az+short(b.az-a.az)*u,
    angle:mix(a.angle,b.angle,cross?q:q*q*(1.6-.6*q)),
    fov:mix(a.fov,b.fov,q), sx:mix(a.sx,b.sx,q), sy:mix(a.sy,b.sy,q)
  });
}
function seatFlight(start,end,t,look) {
  const a=fromOrbit(start), p=push(t), r=turn(t), v=smooth((t-.25)/.60);
  const pos=a.pos.lerp(end.pos,p);
  // Duck beneath the overhanging upper ribbon on the last two lounge rows.
  const lift=1.45-(start.tier===1?2*smooth((end.pos.y-9.44)/.68):0);
  pos.y+=Math.sin(Math.PI*p)*lift;
  return {
    pos, yaw:a.yaw+wrap(end.yaw-a.yaw)*r+look.x*smooth((t-.70)/.30),
    pitch:mix(a.pitch,end.pitch,r)-.14*Math.sin(Math.PI*p)+look.y*smooth((t-.70)/.30),
    fov:mix(a.fov,end.fov,v), sx:a.sx*(1-v), sy:a.sy*(1-v)
  };
}
function setCamera(camera,v,screen,jx=0,jy=0) {
  const {pos,yaw,pitch,fov,sx,sy} = v;
  camera.position.copy(pos);
  const h = Math.cos(pitch);
  camera.lookAt(pos.x+h*Math.cos(yaw),pos.y+Math.sin(pitch),pos.z+h*Math.sin(yaw));
  camera.near = clamp((pos.y-22)*.06,.036,5);
  camera.far = 780;
  camera.aspect=screen.aspect;
  camera.fov=fov;
  camera.updateProjectionMatrix();
  const p = camera.projectionMatrix.elements;
  p[8] = sx + jx;
  p[9] = sy + jy;
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  camera.updateMatrixWorld();
  return camera;
}



function buildSeating(scene, uni) {
  const V = THREE.Vector3;
  const tiers = [
    { d: 1.7, y: .75, rows: 11, rise: .37, base: 51, side: 44, extra: 18 },
    { d: 9.3, y: 6.7, rows: 8, rise: .34, base: 190, side: 34, extra: 25 },
    { d: 11.7, y: 11.2, rows: 14, rise: .40, base: 32, side: 28, extra: 6 }
  ];
  const names = ['East End', 'East Corner', 'Birch Stand', 'Birch Corner',
    'West End', 'West Corner', 'Glacier Stand', 'Glacier Corner'];
  const pitch = .46, depth = .62, aisle = .52, arc = Math.PI / 6;
  const blocks = [];
  const sideOf = i => i < 3 ? 0 : i < 6 ? 1 : i < 11 ? 2 : i < 14 ? 3 :
    i < 17 ? 4 : i < 20 ? 5 : i < 25 ? 6 : 7;

  // Ring coordinates. The second half of the bowl is a half turn of the first.
  function length(i, d) {
    const j = i % 14;
    return j < 3 ? 4.4 : j >= 6 && j < 11 ? 6 : (7 + d) * arc;
  }
  function point(i, t, d) {
    const j = i % 14, sign = i >= 14 ? -1 : 1;
    if (j < 3) return { x: -sign * (22 + d), z: sign * ((j + t) * 4.4 - 6.6), nx: -sign, nz: 0 };
    if (j >= 6 && j < 11) return { x: sign * ((j + t - 6) * 6 - 15), z: sign * (13.6 + d), nx: 0, nz: sign };
    const a = (j + t - (j < 6 ? 6 : 11)) * arc;
    const nx = sign * Math.sin(a), nz = sign * Math.cos(a);
    return { x: (j < 6 ? -15 : 15) * sign + nx * (7 + d), z: sign * 6.6 + nz * (7 + d), nx, nz };
  }
  function xyz(i, t, d, y) {
    const p = point(i, t, d);
    return new V(p.x, y, p.z);
  }

  // Six-bit rows, in viewing order from the opposite stand. Column zero is at -x.
  const lettering = [
    [51, 51, 59, 59, 63, 63, 63, 55, 55, 51, 51],
    [30, 63, 51, 51, 51, 51, 51, 51, 51, 63, 30],
    [62, 63, 51, 51, 51, 62, 60, 62, 54, 55, 51],
    [62, 63, 51, 51, 51, 51, 51, 51, 51, 63, 62],
    [63, 63, 48, 48, 62, 62, 48, 48, 48, 63, 63],
    [51, 51, 59, 59, 63, 63, 63, 55, 55, 51, 51]
  ];
  function letter(column, row) {
    const x = column - 13, glyph = lettering[Math.floor(x / 8)];
    return !!(glyph && x % 8 < 6 && (glyph[12 - row] & (32 >> (x % 8))));
  }
  let seed = 20270313;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  let seatId = 0;
  const entry = (block, r) => block.tier !== 1 && !block.word && (r === 4 || r === 5);
  function populate(block, spec) {
    const { i, side, word, price } = block;
    const rolls = Array.from({ length: 90 }, random);
    let group = 0;
    for (let r = 0; r < spec.rows; r++) {
      const d = spec.d + depth * r, y = spec.y + spec.rise * r;
      const width = length(i, d), n = word ? 13 : Math.floor((width - 2 * aisle) / pitch);
      const spacing = word ? width / 13 : pitch;
      const runs = [[]];
      for (let c = 0; c < n; c++) {
        const across = (c - (n - 1) / 2) * spacing;
        if (entry(block, r) && Math.abs(across) < .72) {
          if (runs.length === 1) runs.push([]);
        } else runs[runs.length - 1].push(.5 - across / width);
      }
      let num = 0, k = 0;
      for (const run of runs) {
        for (let c = 0; c < run.length;) {
          // Two separate strides into the same seeded pool decouple party size
          // from booking status. Never strand a single seat at the end of a run.
          const remain = run.length - c;
          let size = Math.min(remain, 2 + Math.floor(rolls[(group++ * 61 + 59) % 90] * 4));
          if (size === remain - 1) size += size === 5 ? -1 : 1;
          const free = rolls[(r * 25 + k++) % 90] >= .30 + .08 * side;
          for (let j = 0; j < size; j++) {
            const p = point(i, run[c++], d);
            const white = word && letter((24 - i) * 13 + num, r + 1);
            block.seats.push({ ...p, y, id: seatId++, row: r + 1, num: ++num, white, free,
              price: price + (r < 3 ? spec.extra : 0) });
            if (free) block.free++;
          }
        }
      }
    }
  }
  for (let tier = 0; tier < 3; tier++) {
    const spec = tiers[tier], mid = (spec.rows - 1) / 2;
    for (let i = 0; i < 28; i++) {
      const stand = sideOf(i), side = stand % 2 ? .45 : stand % 4 ? 1 : 0;
      const number = 100 * (tier + 1) + i + 1;
      const d = spec.d + mid * depth, p = point(i, .5, d);
      const block = {
        id: blocks.length, i, tier, number, name: names[stand], side,
        price: number === 205 ? 205 : Math.round(spec.base + spec.side * side + (side ? (i * 7 % 5) * 1.4 : 0)),
        word: tier === 2 && stand === 6, seats: [], free: 0, width: length(i, d),
        center: new V(p.x, spec.y + mid * spec.rise + .50, p.z),
        normal: new V(p.nx, 0, p.nz), quads: []
      };
      populate(block, spec);
      // Continuous sloped picking surface just above the treads.
      const front = spec.d - depth / 2, back = spec.d + (spec.rows - .5) * depth;
      const low = spec.y - .5 * spec.rise + .51, high = low + spec.rows * spec.rise;
      const segments = stand % 2 ? 8 : 1;
      for (let k = 0; k < segments; k++) {
        const a = k / segments, b = (k + 1) / segments;
        block.quads.push([xyz(i, a, front, low), xyz(i, a, back, high),
          xyz(i, b, back, high), xyz(i, b, front, low)]);
      }
      blocks.push(block);
    }
  }

  // One indexed mesh for the concrete tiers, half-steps and recessed portals.
  const pos = [], norm = [], index = [], surface = [];
  function face(a, b, c, d, kind, blockId) {
    const n = new V().subVectors(b, a).cross(new V().subVectors(d, a)).normalize();
    const start = pos.length / 3;
    const vertices = [a, b, c, d];
    for (let v = 0; v < 4; v++) {
      const p = vertices[v];
      pos.push(p.x, p.y, p.z);
      norm.push(n.x, n.y, n.z);
      surface.push(kind, blockId, v > 1 ? 1 : 0, v === 1 || v === 2 ? 1 : 0);
    }
    index.push(start, start + 1, start + 2, start, start + 2, start + 3);
  }
  function terrace(block) {
    const { id, i, tier, word } = block, spec = tiers[tier];
    const { rise, y, rows, d } = spec;
    const segments = sideOf(i) % 2 ? 4 : 1;
    const at = (t, offset, h) => xyz(i, t, offset, h);
    const edge = (s, x, offset, h) => at(s + (s ? -1 : 1) * x / length(i, offset), offset, h);
    const opening = (s, offset, h) => at(.5 + s * .72 / length(i, offset), offset, h);
    for (let r = 0; r < rows; r++) {
      const h = y + r * rise, lo = d + (r - .5) * depth, hi = lo + depth;
      const portal = entry(block, r);
      for (const s of [-1, 1]) {
        const gapA = portal ? .72 / length(i, lo) : 0;
        const gapB = portal ? .72 / length(i, hi) : 0;
        const t = (k, gap) => .5 + s * gap + (.5 - gap) * (k / segments - (s < 0 ? 1 : 0));
        for (let k = 0; k < segments; k++) {
          const a = t(k, gapA), b = t(k + 1, gapA);
          const left = at(a, lo, h), right = at(b, lo, h);
          face(left, at(t(k, gapB), hi, h), at(t(k + 1, gapB), hi, h), right, 0, id);
          face(at(a, lo, h - rise), left, right, at(b, lo, h - rise), 0, id);
        }
        if (portal) {
          const bottom = y + 3 * rise - .015;
          face(opening(s, lo, bottom), opening(s, lo, h + .13),
            opening(s, hi, h + .13), opening(s, hi, bottom), 2, id);
        }
      }
      if (portal) {
        const floor = y + 3 * rise - .015;
        face(opening(-1, lo, floor), opening(-1, hi, floor), opening(1, hi, floor), opening(1, lo, floor), 2, id);
        if (r === 5) {
          const end = hi - .006;
          face(opening(-1, end, floor), opening(-1, end, h + .11),
            opening(1, end, h + .11), opening(1, end, floor), 3, id);
        }
      }
      if (word) continue;
      // Each side contributes half an aisle, with two treads per seat row.
      const w = aisle * 1.1;
      for (let side = 0; side <= 1; side++) {
        const a = side ? w : 0, b = side ? 0 : w;
        for (let step = 0; step < 2; step++) {
          const start = lo + depth * .5 * step - .009, end = start + depth * .5;
          const top = h + rise * step * .5 + .02, bottom = top - rise * .5 - .025;
          const l = edge(side, a, start, top), rgt = edge(side, b, start, top);
          face(l, edge(side, a, end, top), edge(side, b, end, top), rgt, 1, id);
          face(edge(side, a, start, bottom), l, rgt, edge(side, b, start, bottom), 1, id);
          face(edge(side, w, start, bottom), edge(side, w, start, top),
            edge(side, w, end, top), edge(side, w, end, bottom), 1, id);
        }
      }
    }
  }
  for (const b of blocks) terrace(b);
  const concrete = new THREE.BufferGeometry();
  concrete.setIndex(index);
  concrete.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  concrete.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  concrete.setAttribute('surface', new THREE.Float32BufferAttribute(surface, 4));
  const highlights = `
    uniform float uHover[84];
    uniform float uChosen;
    uniform float uSelection;
    float selected(float block) { return (1.0 - step(.5, abs(block - uChosen))) * uSelection; }
  `;
  const decks = new THREE.Mesh(concrete, new THREE.ShaderMaterial({
    uniforms: uni, side: THREE.DoubleSide,
    vertexShader: `
      ${lightGLSL}
      ${highlights}
      attribute vec4 surface;
      varying vec3 vPosition, vLight;
      varying vec4 vSurface;
      void main() {
        vPosition = position;
        vLight = lightAt(position, normal);
        float glow = .42 * uHover[int(surface.y)] + .10 * selected(surface.y);
        vSurface = vec4(surface.x, glow, surface.zw);
        gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.);
      }
    `,
    fragmentShader: `
      ${lightGLSL}
      varying vec3 vPosition, vLight;
      varying vec4 vSurface;
      void main() {
        vec3 c;
        if (vSurface.x < .5) {
          float grain = hash21(floor((vPosition.xz + .42 * vPosition.y) * 25.));
          c = mix(vec3(.030,.018,.019), vec3(.055,.034,.034), grain);
          c = mix(c, pink, vSurface.y) * vLight;
        } else if (vSurface.x < 1.5) {
          c = vec3(.40,.35,.335) * vLight;
        } else if (vSurface.x < 2.5) {
          c = vec3(.0045,.003,.0034) * vLight;
        } else {
          vec2 q = (vSurface.zw - vec2(.5,.85)) * vec2(3.7,2.1);
          c = vec3(.016,.009,.008) + vec3(.32,.17,.095) * exp(-dot(q,q));
        }
        gl_FragColor = vec4(c,1.);
      }
    `
  }));
  decks.name = 'Terraces and aisles';
  scene.add(decks);

  // The two chair meshes share the same local coordinates. The seat faces -z.
  function chairGeometry(detail) {
    const coords = [], normals = [], frame = [], indices = [];
    function vertex(x, y, z, nx, ny, nz, isFrame) {
      coords.push(x, y, z);
      normals.push(nx, ny, nz);
      frame.push(isFrame);
    }
    function box(w, h, d, x, y, z, angle = 0, isFrame = 0) {
      const g = new THREE.BoxGeometry(w, h, d).rotateX(angle).translate(x, y, z);
      const base = coords.length / 3;
      for (const index of g.index.array) indices.push(base + index);
      coords.push(...g.attributes.position.array);
      normals.push(...g.attributes.normal.array);
      for (let i = 0; i < g.attributes.position.count; i++) frame.push(isFrame);
      g.dispose();
    }
    // Sweep a quarter-round edge along the perimeter of a rounded rectangle.
    function cushion(w, h, d, radius, bevel, cx, cy, cz, angle, isFrame = 0) {
      const base = coords.length / 3, sides = 12;
      const cos = Math.cos(angle), sin = Math.sin(angle);
      const rings = [-Math.PI / 2, -Math.PI / 4, 0, 0, Math.PI / 4, Math.PI / 2];
      for (let j = 0; j < rings.length; j++) {
        const a = rings[j], ca = Math.cos(a), sa = Math.sin(a);
        const z = (j < 3 ? -1 : 1) * (d / 2 - bevel) + bevel * sa;
        const r = radius - bevel * (1 - ca);
        for (let i = 0; i < sides; i++) {
          const corner = Math.floor(i / 3), t = corner * Math.PI / 2 + i % 3 * Math.PI / 4;
          const u = Math.cos(t), v = Math.sin(t);
          const x = (w / 2 - radius) * (corner === 0 || corner === 3 ? 1 : -1) + r * u;
          const y = (h / 2 - radius) * (corner < 2 ? 1 : -1) + r * v;
          vertex(cx + x, cy + y * cos - z * sin, cz + y * sin + z * cos,
            u * ca, v * ca * cos - sa * sin, v * ca * sin + sa * cos, isFrame);
          if (j) {
            const a0 = base + (j - 1) * sides + i, a1 = base + (j - 1) * sides + (i + 1) % sides;
            indices.push(a0, a1, a1 + sides, a0, a1 + sides, a0 + sides);
          }
        }
      }
      const last = base + (rings.length - 1) * sides;
      for (let i = 1; i < sides - 1; i++) {
        indices.push(base, base + i + 1, base + i, last, last + i, last + i + 1);
      }
    }
    if (!detail) {
      box(.40, .07, .36, 0, .40, 0);
      box(.40, .46, .07, 0, .66, .166, .16);
    } else {
      cushion(.40, .40, .075, .047, .027, 0, .40, -.019, -Math.PI / 2);
      cushion(.41, .50, .065, .052, .025, 0, .66, .164, .16);
      cushion(.418, .502, .027, .051, .012, 0, .654, .205, .16, 1);
      box(.389, .042, .34, 0, .348, -.006, 0, 1);
      for (const s of [-1, 1]) {
        box(.036, .34, .064, .165 * s, .17, .008, 0, 1);
        box(.026, .23, .045, .201 * s, .461, .106, 0, 1);
        box(.039, .044, .315, .207 * s, .586, -.004, 0, 1);
      }
    }
    const g = new THREE.InstancedBufferGeometry();
    g.setIndex(indices);
    g.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    g.setAttribute('frame', new THREE.Float32BufferAttribute(frame, 1));
    return g;
  }
  const detailedBlocks = new V(-1, -1, -1);
  function chairMesh(detail, count) {
    const geometry = chairGeometry(detail);
    const attrs = ['origin', 'chairData', 'fabric'];
    for (const name of attrs) {
      const attr = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4);
      if (detail) attr.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute(name, attr);
    }
    const material = new THREE.ShaderMaterial({
      uniforms: { ...uni, detailedBlocks: { value: detailedBlocks } },
      defines: detail ? {} : { FAR_SEAT: 1 },
      vertexShader: `
        ${lightGLSL}
        ${highlights}
        uniform float uSeat;
        uniform vec3 detailedBlocks;
        attribute vec4 origin, chairData, fabric;
        attribute float frame;
        varying vec3 vColor;
        void main() {
          float block = origin.w;
          #ifdef FAR_SEAT
            if (any(equal(detailedBlocks, vec3(block)))) {
              vColor = vec3(0.);
              gl_Position = vec4(2.,2.,2.,1.);
              return;
            }
          #endif
          vec2 outward = chairData.xy;
          mat2 rotation = mat2(outward.y,-outward.x, outward.x,outward.y);
          vec3 p = origin.xyz + vec3(position.xy,position.z);
          p.xz = origin.xz + rotation * position.xz;
          vec3 n = normal;
          n.xz = rotation * normal.xz;
          vec3 light = lightAt(p,n);
          float base = .70 + .30 * smoothstep(.31,.9,position.y);
          if (frame > .5) {
            vColor = vec3(.012,.009,.010) * light;
          } else {
            float activeSeat = selected(block);
            vec3 litPink = pink * (.32 + .68 * light);
            vColor = mix(fabric.rgb * light, litPink, uHover[int(block)]);
            vec3 chosen = mix(vec3(.040,.024,.027) * light, 1.05 * litPink, chairData.w);
            vColor = mix(vColor, chosen, activeSeat) * base;
            if (abs(uSeat - chairData.z) < .5) vColor = vec3(2.1,2.25,2.4);
          }
          gl_Position = projectionMatrix * viewMatrix * vec4(p,1.);
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        void main() { gl_FragColor = vec4(vColor,1.); }
      `
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.name = detail ? 'Padded chairs' : 'Distant chairs';
    scene.add(mesh);
    function fill(batch) {
      let k = 0;
      const { origin, chairData, fabric } = geometry.attributes;
      for (const block of batch) {
        for (const seat of block.seats) {
          origin.setXYZW(k, seat.x, seat.y, seat.z, block.id);
          chairData.setXYZW(k, seat.nx, seat.nz, seat.id, +seat.free);
          const t = seat.tint;
          if (seat.white) fabric.setXYZW(k, .86, .80, .74, 1);
          else if (block.tier === 1) fabric.setXYZW(k, .026 + .019*t, .017 + .014*t, .019 + .015*t, 1);
          else fabric.setXYZW(k, .120 + .080*t, .0085 + .007*t, .012 + .009*t, 1);
          k++;
        }
      }
      for (const name of attrs) geometry.attributes[name].needsUpdate = true;
      geometry.instanceCount = k;
      mesh.visible = !!k;
    }
    return fill;
  }
  for (const block of blocks) for (const seat of block.seats) seat.tint = random();
  const far = chairMesh(false, seatId);
  const near = chairMesh(true, 3 * Math.max(...blocks.map(b => b.seats.length)));
  far(blocks);
  near([]);
  function setNear(block) {
    if (!block) {
      detailedBlocks.set(-1, -1, -1);
      near([]);
      return;
    }
    if (detailedBlocks.y === block.id) return;
    const ids = [-1, 0, 1].map(delta => block.tier * 28 + (block.i + delta + 28) % 28);
    detailedBlocks.fromArray(ids);
    near(ids.map(id => blocks[id]));
  }
  return { blocks, point, length, setNear };
}


function buildBowl(scene, uni, arena, iceImage) {
  const {point, length} = arena;
  const tau = Math.PI * 2;
  function paint(w, h, draw, repeat = false) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    draw(c.getContext('2d'), w, h);
    const texture = new THREE.CanvasTexture(c);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    if (repeat) texture.wrapS = THREE.RepeatWrapping;
    return texture;
  }

  const ice = paint(2816, Math.round(27.2 * 64), (g, w, h) => {
    g.fillStyle = '#dfe7ec';
    g.fillRect(0, 0, w, h);
    g.save();
    g.globalAlpha = .55;
    g.drawImage(iceImage, 0, 0, iceImage.width / 2, iceImage.height, 0, 0, w / 2, h);
    g.translate(w, 0);
    g.scale(-1, 1);
    g.drawImage(iceImage, 0, 0, iceImage.width / 2, iceImage.height, 0, 0, w / 2, h);
    g.restore();

    // Canvas coordinates now match metres on the rink, including the goal mouths.
    g.translate(w / 2, h / 2);
    g.scale(w / 44, h / 27.2);
    const red = '#b3202c', blue = '#1f55a8';
    function line(x1, z1, x2, z2, width, style) {
      g.strokeStyle = style;
      g.lineWidth = width;
      g.beginPath();
      g.moveTo(x1, z1);
      g.lineTo(x2, z2);
      g.stroke();
    }
    function circle(x, z, radius, color, width = 0) {
      g.beginPath();
      g.arc(x, z, radius, 0, tau);
      if (width) {
        g.strokeStyle = color;
        g.lineWidth = width;
        g.stroke();
      } else {
        g.fillStyle = color;
        g.fill();
      }
    }
    line(0, -14, 0, 14, .24, red);
    for (let n = -31; n <= 31; ++n) line(0, n * .44 - .103, 0, n * .44 + .103, .104, '#dfe7ec');
    circle(0, 0, 3.6, blue, .082);
    circle(0, 0, .27, blue);
    for (const s of [-1, 1]) {
      line(s * 7.5, -14, s * 7.5, 14, .28, blue);
      g.save();
      g.translate(s * 18.3, 0);
      g.scale(-s, 1);
      g.beginPath();
      g.arc(0, 0, 1.7, -Math.PI / 2, Math.PI / 2);
      g.fillStyle = '#9ac5da';
      g.fill();
      g.strokeStyle = red;
      g.lineWidth = .06;
      g.stroke();
      g.restore();
      line(s * 18.3, -14, s * 18.3, 14, .08, red);
      for (const t of [-1, 1]) {
        const x = s * 14.1, z = t * 6.7;
        circle(x, z, 3.6, red, .078);
        circle(x, z, .27, red);
        circle(s * 5.9, z, .215, red);
        for (const a of [-1, 1]) {
          for (const b of [-1, 1]) {
            line(x + a * .51, z + b * .24, x + a * 1.23, z + b * .24, .054, red);
            line(x + a * .51, z + b * .24, x + a * .51, z + b * .87, .054, red);
            line(x + a * .43, z + b * 3.57, x + a * .43, z + b * 4.02, .069, red);
          }
        }
      }
    }
  });

  const ribbon = paint(4096, 192, (g, w, h) => {
    const message = 'TONIGHT 19:45 • WELCOME CALDER BAY • GAME DAY 27 • NORDEN WOLVES • LEAGUE NIGHT';
    g.fillStyle = '#000';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#fff';
    g.font = '400 74px "Bebas Neue"';
    const runs = message.split(' ');
    const spaces = runs.reduce((n, word) => n + (word === '•' ? 2 : 0), 0);
    const width = runs.reduce((n, word) => n + g.measureText(word).width, 0);
    const gap = (w - width - (runs.length - spaces - 1) * 19) / (spaces + 2);
    const metrics = g.measureText(message);
    const base = (h + metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
    let x = gap;
    runs.forEach((word, i) => {
      g.fillText(word, x, base);
      x += g.measureText(word).width + (word === '•' || runs[i + 1] === '•' ? gap : 19);
    });
  }, true);

  const vertexShader = `
    attribute float surface;
    varying vec2 vUv;
    varying vec3 vP, vN;
    varying float vSurface;
    void main() {
      vSurface = surface;
      vUv = uv;
      vP = position;
      vN = normal;
      gl_Position = projectionMatrix * viewMatrix * vec4(position,1.);
    }`;
  const common = `
    uniform float uInside;
    varying vec2 vUv;
    varying vec3 vP, vN;
    varying float vSurface;
    ${lightGLSL}
    float lineAA(float d, float radius) {
      float aa = max(.0001, fwidth(d)*.5);
      return clamp((radius+aa-abs(d))/(aa*2.), 0., min(1.,radius/aa));
    }`;
  function batch(name, fragment, uniforms = {}, transparent = false) {
    const xyz = [], nrm = [], uv = [], type = [], indices = [];
    function vert(p, n, u, v, id) {
      xyz.push(...p);
      nrm.push(...n);
      uv.push(u, v);
      type.push(id);
    }
    function quad(id, a, b, c, d, n, m, u0, u1, v0 = 0, v1 = 1) {
      const k = type.length;
      vert(a, n, u0, v0, id);
      vert(b, m, u1, v0, id);
      vert(c, m, u1, v1, id);
      vert(d, n, u0, v1, id);
      indices.push(k, k+1, k+2, k, k+2, k+3);
    }
    function finish() {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geometry.setAttribute('surface', new THREE.Float32BufferAttribute(type, 1));
      geometry.setIndex(indices);
      const material = new THREE.ShaderMaterial({
        name, uniforms: {uInside: uni.uInside, ...uniforms}, vertexShader,
        fragmentShader: common + fragment, side: THREE.DoubleSide,
        transparent, depthWrite: !transparent, forceSinglePass: true
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = name;
      scene.add(mesh);
      return mesh;
    }
    return {quad, finish, vert, indices};
  }

  const sheet = batch('Ice', `
    uniform sampler2D sheetMap;
    void main() {
      vec2 p = vP.xz;
      vec2 q = abs(p);
      vec2 edge = q - vec2(15.,6.6);
      float margin = 7. - length(max(edge, vec2(0.))) - min(0.,max(edge.x,edge.y));
      float lift = exp(-dot(p*vec2(.061,.09),p*vec2(.061,.09)));
      vec3 c = texture2D(sheetMap,vUv).rgb * (1. + .18*lift);
      // Two banks of five overlapping floodlight pools.
      vec2 pool = vec2(0.);
      for(int i=0;i<5;++i) {
        vec2 r = vec2(p.x - float(i-2)*8.2, q.y-6.3);
        pool += exp(-vec2(.074,.021)*dot(r,r));
      }
      c += vec3(.96,.99,1.) * dot(pool,vec2(.117,.024));
      c *= 1. - .30*exp(-margin*2.4);
      vec2 goal = (vec2(q.x-18.73,p.y))/vec2(.73,1.09);
      c *= 1. - .18*exp(-dot(goal,goal)*1.5);
      if (uInside>.001) {
        vec3 ray = normalize(vP-cameraPosition);
        float fresnel = pow(1.-clamp(-ray.y,0.,1.),4.)*uInside;
        vec2 dir = ray.xz / max(.001,-ray.y);
        // Reflect a ray off the ice and intersect the two tilted lamp banks.
        vec2 hit = p + dir*18.65;
        float lit = 1. - smoothstep(13.,17.,abs(hit.x));
        float dy = abs(hit.y)-33.8;
        float glare = lit*exp(-dy*dy*.092);
        float stripe = .67+.33*cos(hit.x*6.82955);
        vec2 edgeDist = (vec2(31.,22.6)-sign(dir)*p)/max(abs(dir),vec2(.001));
        float standY = min(edgeDist.x,edgeDist.y);
        float club = smoothstep(4.5,6.5,standY)*(1.-smoothstep(9.,10.8,standY));
        vec3 stands = mix(vec3(.105,.007,.011),vec3(.032,.018,.021),club);
        vec3 reflected = stands + vec3(3.7,3.55,3.2)*glare*stripe;
        c = mix(c,reflected,.54*fresnel);
      }
      gl_FragColor = vec4(c,1.);
    }`, {sheetMap:{value:ice}});

  const solid = batch('Bowl and boards', `
    uniform sampler2D ribbonMap;
    void main() {
      float kind = vSurface;
      vec3 n = normalize(vN);
      vec3 eye = normalize(cameraPosition-vP);
      if (dot(n,eye)<0.) n=-n;
      vec3 illum = lightAt(vP,n);
      vec3 c = vec3(.0045,.003,.0034)*illum;
      if (kind<.5) {
        // Recessed walls.
        c += vec3(.0018,.0008,.0012);
      } else if (kind<1.5) {
        float grain = hash21(floor(vP.xz*60.)+vP.yy);
        c = mix(vec3(.030,.018,.019),vec3(.055,.034,.034),grain)*illum;
      } else if (kind<2.5) {
        c = vec3(.84,.89,.92)*(illum*.64 + vec3(.43,.45,.47));
        c *= 1.-.13*lineAA(mod(vUv.x+1.2,2.4)-1.2,.008);
      } else if (kind<3.5) {
        c = vec3(.95,.51,.041)*(illum+.38);
      } else if (kind<4.5) {
        c = vec3(.61,.009,.018)*(illum+.29);
        c += .24*pow(max(0.,dot(n,normalize(eye+vec3(.16,.94,.2)))),12.);
      } else if (kind<5.5) {
        c = vec3(.18,.205,.215)*(illum+.22);
        c += .32*pow(1.-clamp(dot(eye,n),0.,1.),4.);
      } else if (kind<6.5) {
        c = vec3(.64,.77,.82)*(illum+.63);
      } else if (kind<8.5) {
        vec3 emit = kind<7.5 ? vec3(1.25,1.22,1.18) : vec3(1.5,.86,.42);
        float lettering = texture2D(ribbonMap,vec2(-vUv.x/34.,vUv.y)).r;
        float panel = 1.-.13*lineAA(mod(vUv.x+1.,2.)-1.,.012);
        c = emit * (1.-.995*lettering)*panel;
      } else if (kind<9.5) {
        c = vec3(2.32,1.73,1.12);
      } else if (kind<10.5) {
        float y = vUv.y;
        float pane = floor((vUv.x+1.55)/3.1);
        float level = .44 + .53*hash21(vec2(pane,27.));
        float trim = 1.-.96*lineAA(mod(vUv.x,3.1)-1.55,.054);
        float rail = 1.-.89*lineAA(vP.y-10.12,.033);
        float downlight = .21*exp(-2.8*abs(mod(vUv.x+1.55,3.1)-1.55));
        c = vec3(1.,.56,.26)*(.18+.83*y*y+downlight)*level*trim*rail;
      } else if (kind<11.5) {
        // Reflective smoked glass, vertical mullions and interior light.
        float u = vUv.x;
        float y = vP.y;
        vec2 pane = floor(vec2((u+1.05)/2.1,(y-.75)/4.6));
        float random = hash21(pane+vec2(49.,170.));
        float slat = lineAA(mod(u,2.1)-1.05,.049);
        float inside = smoothstep(.53,.985,random)*(.18+.72*fract((y-.75)/4.6));
        float refl = pow(1.-clamp(dot(eye,n),0.,1.),3.);
        c = vec3(.005,.0031,.0055) + vec3(.033,.017,.023)*refl;
        c += vec3(.24,.101,.039)*inside*(1.-smoothstep(10.,17.7,y));
        c *= 1.-.86*slat;
        float d = y - (.75+clamp(floor((y+1.55)/4.6),0.,2.)*4.6);
        float glow = .095*exp(-abs(d)*2.55);
        c += vec3(1.,.62,.36)*(1.7*lineAA(d,.054)+glow);
      } else {
        // Folded metal coping, seen mainly from above.
        float joint = lineAA(mod(vUv.x+1.05,2.1)-1.05,.024);
        c = vec3(.043,.027,.029)*(illum+.12)*(1.-joint*.68);
      }
      gl_FragColor = vec4(c,1.);
    }`, {ribbonMap:{value:ribbon}});

  const clear = batch('Rink glazing and goal nets', `
    void main() {
      vec3 n = normalize(vN);
      vec3 eye = normalize(cameraPosition-vP);
      float fresnel = pow(1.-min(1.,abs(dot(eye,n))),3.);
      if (vSurface<.5) {
        float shine = pow(max(0.,dot(reflect(-eye,n),normalize(vec3(-.34,.82,.31)))),10.);
        gl_FragColor = vec4(vec3(.42,.59,.67)+shine,.044+.18*fresnel);
      } else {
        vec2 grid = vUv/.054;
        vec2 d = abs(fract(grid+.5)-.5);
        vec2 w = max(fwidth(grid),vec2(.001));
        vec2 thread = clamp((.033+.5*w-d)/w,vec2(0.),min(vec2(1.),.066/w));
        thread = mix(thread,vec2(.066),smoothstep(vec2(.5),vec2(1.),w));
        gl_FragColor = vec4(vec3(.51,.57,.60), max(thread.x,thread.y)*.88+.04);
      }
    }`, {}, true);

  const lights = batch('Floodlight banks', `
    void main() {
      if (cameraPosition.y>=19.45 || uInside<.01) discard;
      vec2 cell = vec2(mod(vUv.x,.92)-.46,mod(vUv.y,.5)*1.83-.4575);
      float r = length(cell);
      float aa = max(fwidth(r)*.6,.002);
      float lens = 1.-smoothstep(.30-aa,.30+aa,r);
      float bezel = 1.-smoothstep(.357-aa,.357+aa,r);
      float centerY = vUv.y<.5 ? 18.2875 : 19.0625;
      float visible = smoothstep(0.,.65,centerY-cameraPosition.y)*uInside;
      vec3 lamp = vec3(5.7,5.9,6.0)*(1.-.42*r);
      vec3 base = vec3(.009,.007,.008) + bezel*vec3(.13,.14,.15);
      gl_FragColor = vec4(base+lamp*lens*visible,1.);
    }`);

  function around(d, visit) {
    let s = 0;
    for (let i = 0; i < 28; ++i) {
      const count = length(i,1) === length(i,0) ? 1 : 8;
      const size = length(i,d) / count;
      for (let k=0;k<count;k++) {
        visit(i,k/count,(k+1)/count,s,s+size);
        s += size;
      }
    }
    return s;
  }
  const xyz = (p,y) => [p.x,y,p.z];
  const up = [0,1,0];
  sheet.vert([0,0,0],up,.5,.5,0);
  let vertices = 0;
  const perimeter = around(0,(i,t) => {
    const p = point(i,t,0);
    sheet.vert(xyz(p,0),up,.5+p.x/44,.5-p.z/27.2,0);
    if (vertices) sheet.indices.push(0,vertices,vertices+1);
    vertices++;
  });
  sheet.indices.push(0,vertices,1);
  sheet.finish();

  // A profile segment swept around the same offset rectangle as all seating rows.
  function band(id,d0,y0,d1,y1,target = solid) {
    const normal = p => [p.nx*(y1-y0),d0-d1,p.nz*(y1-y0)];
    around((d0+d1)/2,(i,a,b,u,v) => {
      const p = point(i,a,d0), q = point(i,b,d0);
      target.quad(id, xyz(p,y0), xyz(q,y0), xyz(point(i,b,d1),y1), xyz(point(i,a,d1),y1),
        normal(p), normal(q),u,v);
    });
  }
  function profile(d, y, segments) {
    for (const [id,end,top] of segments) {
      band(id,d,y,end,top);
      d = end;
      y = top;
    }
  }
  profile(0,0,[
    [3,0,.16],[2,0,1.058],[4,0,1.1],[4,.2,1.1],[2,.2,.38],
    [1,1.39,.38]
  ]);
  band(0,.1,1.1,.1,2.7,clear);
  band(6,.1,2.675,.1,2.7);
  band(6,.085,2.7,.115,2.7);
  profile(8.21,4.45,[
    [0,8.21,5],[0,8.8,5],[0,8.8,5.75],[7,8.8,6.60],[0,8.8,6.7],[1,8.99,6.7]
  ]);
  profile(13.95,9.08,[
    [1,14.94,9.08],[10,14.94,12.6],[0,11.3,10.45],
    [8,11.3,11.30],[0,11.3,11.34],[9,11.3,11.60],[12,11.39,11.60],[0,11.39,11.2]
  ]);
  profile(20.07,16.4,[
    [0,20.07,17.7],[12,21.6,17.7],[12,21.6,17.45],[0,21.45,17.45],[11,20.9,-.15]
  ]);
  for (const s of [-1,1]) {
    const n = [0,-.53,-s*.85];
    lights.quad(0,[-14.7,17.9,34.3*s],[14.7,17.9,34.3*s],[14.7,19.45,33.34*s],
      [-14.7,19.45,33.34*s],n,n,0,29.4);
  }
  lights.finish();

  // Build all cylindrical supports in the opaque batch.
  function tube(id,a,b,r,sides) {
    const start = new THREE.Vector3(...a), end = new THREE.Vector3(...b);
    const axis = end.clone().sub(start).normalize();
    const u = new THREE.Vector3().crossVectors(axis,Math.abs(axis.y)<.9 ?
      new THREE.Vector3(0,1,0) : new THREE.Vector3(1,0,0)).normalize();
    const v = new THREE.Vector3().crossVectors(axis,u);
    const normal = i => u.clone().multiplyScalar(Math.cos(i*tau/sides)).addScaledVector(v,Math.sin(i*tau/sides));
    const at = (p,n) => p.clone().addScaledVector(n,r).toArray();
    let n = normal(0);
    for (let i=1;i<=sides;i++) {
      const m = normal(i);
      solid.quad(id,at(start,n),at(start,m),at(end,m),at(end,n),n.toArray(),m.toArray(),0,1);
      n=m;
    }
  }
  const spacing = perimeter/Math.round(perimeter/1.2);
  let next = 0;
  around(0,(i,a,b,u,v) => {
    while (next<v-.0001) {
      const p = point(i,a+(b-a)*(next-u)/(v-u),.1);
      tube(5,xyz(p,1.1),xyz(p,2.7),.019,6);
      next += spacing;
    }
  });
  for (const s of [-1,1]) {
    const front = (z,y) => [s*18.30,y,z];
    const back = (z,y) => [s*(19.40-.39*y),y,z];
    for (const t of [-1,1]) {
      const a = front(t*.92,0), b = front(t*.92,1.24);
      const c = back(t*.80,1.21), d = back(t*.80,0);
      tube(4,a,b,.032,10);
      tube(4,a,d,.025,8);
      tube(6,b,c,.018,8);
      tube(6,c,d,.014,8);
      const n = [0,0,t];
      clear.quad(1,a,d,c,b,n,n,0,1.1,0,1.22);
    }
    tube(4,front(-.95,1.24),front(.95,1.24),.033,10);
    tube(4,back(-.8,0),back(.8,0),.025,8);
    tube(6,back(-.8,1.21),back(.8,1.21),.018,8);
    const n = [s,.39,0];
    clear.quad(1,back(-.8,0),back(.8,0),back(.8,1.21),back(-.8,1.21),n,n,0,1.6,0,1.3);
    clear.quad(1,front(-.92,1.24),front(.92,1.24),back(.8,1.21),back(-.8,1.21),up,up,0,1.84,0,.63);
  }
  solid.finish();
  clear.finish();
}


function buildWorld(scene, uni, arena, iceImage, treeImage, overviewCamera) {
  const tau = Math.PI * 2;
  const world = new THREE.Group();
  world.name = 'Winter grounds';
  scene.add(world);
  let seed = 309731;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);

  function canvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  function photo(image) {
    const t = new THREE.Texture(image);
    t.anisotropy = 8;
    t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  }
  function surface(geometry, vertexShader, fragmentShader, opts = {}) {
    const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      vertexShader, fragmentShader, uniforms: uni, ...opts
    }));
    world.add(mesh);
    return mesh;
  }

  // Sky sits at the back of the depth buffer even when the lens uses a short far plane.
  const sky = surface(new THREE.SphereGeometry(420, 32, 20), `
    varying vec3 ray;
    void main(){
      ray = position - cameraPosition;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
      gl_Position.z = gl_Position.w;
    }`, `
    varying vec3 ray;
    uniform float uInside;
    void main(){
      float h = normalize(ray).y;
      float haze = 1. - smoothstep(-.10, .64, h);
      vec3 night = vec3(.0027,.00095,.00155);
      vec3 dust = mix(vec3(.007,.0023,.0044),vec3(.072,.026,.042),haze*haze);
      gl_FragColor = vec4(mix(night,dust,uInside),1.);
    }`, { side: THREE.BackSide, depthWrite: false });
  sky.renderOrder = 1000;
  sky.frustumCulled = false;

  // All lamp illumination is painted once and sampled in world coordinates.
  const map = canvas(1024,1024);
  const ctx = map.getContext('2d');
  ctx.fillStyle = 'black';
  ctx.fillRect(0,0,1024,1024);
  ctx.globalCompositeOperation = 'lighter';
  const shapes = [];
  const halos = [];
  function box(x,y,z,w,h,d,yaw,color) {
    shapes.push({ x,y,z,w,h,d,yaw,color });
  }
  function lamp(x,z) {
    const cx = (x / 170 + .5) * 1024;
    const cy = (.5 - z / 170) * 1024;
    const radius = 3.8 * 1024 / 170;
    const g = ctx.createRadialGradient(cx,cy,0,cx,cy,radius);
    for (const [r,v] of [[0,51],[.12,47],[.28,35],[.48,18],[.68,7],[.86,2],[1,0]]) {
      g.addColorStop(r, `rgb(${v}, ${v}, ${v})`);
    }
    ctx.fillStyle = g;
    ctx.fillRect(cx - radius,cy - radius,2*radius,2*radius);
    box(x,1.6,z,.09,3.2,.09,0,[.016,.010,.012]);
    box(x,3.2,z,.24,.21,.24,0,[5.6,3.1,1.55]);
    halos.push([x,3.2,z,1.9,.34,.15,.067]);
  }
  function ring(offset, spacing) {
    const lengths = Array.from({length:28},(_,i)=>arena.length(i,offset));
    const total = lengths.reduce((a,b)=>a+b,0);
    const n = Math.round(total/spacing);
    for (let j=0; j<n; ++j) {
      let dist = (j + .36 + (random()-.5)*.36)*total/n;
      let i = 0;
      while (i<27 && dist>lengths[i]) dist-=lengths[i++];
      const p = arena.point(i,dist/lengths[i],offset+(random()-.5)*1.5);
      lamp(p.x,p.z);
    }
  }
  ring(26.5,9);
  ring(32.6,15);

  function roadPoint(d,a) {
    const rx = 21+d, rz = 13.5+d;
    return {x:rx*Math.cos(a),z:rz*Math.sin(a),angle:Math.atan2(-rx*Math.sin(a),rz*Math.cos(a))};
  }
  for (const [offset, count, phase] of [[39.15,34,.52],[48.35,19,.07]]) {
    for (let j=0; j<count; ++j) {
      const p = roadPoint(offset,(j+phase)*tau/count);
      lamp(p.x,p.z);
    }
  }

  // Local +z points along each lane. Only two body boxes are needed at this scale.
  for (let i=0; i<14; ++i) {
    const reverse = i%2;
    const a = tau * (i + .14 + random()*.77) / 14;
    const {x,z,angle} = roadPoint(reverse ? 45.4 : 42.6, a);
    const yaw = angle + Math.PI*reverse;
    const sx = Math.sin(yaw), sz = Math.cos(yaw);
    const length = 3.48+random()*.59;
    const paint = .020+random()*.043;
    box(x,.38,z,1.49,.61,length,yaw,[paint,paint*.69,paint*.74]);
    box(x-sx*.21,.905,z-sz*.21,1.34,.54,length*.57,yaw,[.012,.009,.012]);
    for (const edge of [-1,1]) {
      for (const dir of [-1,1]) {
        const px = x + dir * sx * length/2 + edge * sz * .53;
        const pz = z + dir * sz * length/2 - edge * sx * .53;
        const color = dir>0 ? [4.7,3.74,2.82] : [3.5,.046,.012];
        box(px,.543,pz,.298,.18,.165,yaw,color);
        halos.push([px,.58,pz,1.25,...color.map(c=>c*.041)]);
      }
    }
  }
  const street = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1,1,1), new THREE.ShaderMaterial({
      uniforms:uni,
      vertexShader:`
        ${lightGLSL}
        varying vec3 lit;
        void main(){
          vec4 p = instanceMatrix * vec4(position,1.);
          vec3 n = normalize(mat3(instanceMatrix)*normal);
          lit = instanceColor.r>1. ? instanceColor : instanceColor*lightAt(p.xyz,n);
          gl_Position = projectionMatrix * modelViewMatrix * p;
        }`,
      fragmentShader:`
        varying vec3 lit;
        void main(){ gl_FragColor = vec4(lit,1.); }`
    }),shapes.length
  );
  const m = new THREE.Matrix4(), rgb = new THREE.Color(), size = new THREE.Vector3();
  shapes.forEach(({x,y,z,w,h,d,yaw,color},i) => {
    m.makeRotationY(yaw).scale(size.set(w,h,d)).setPosition(x,y,z);
    street.setMatrixAt(i,m);
    street.setColorAt(i,rgb.fromArray(color));
  });
  world.add(street);

  // Cropping before mip generation keeps the ice half out of the snow at every scale.
  const snowCanvas = canvas(iceImage.width/2,iceImage.height);
  snowCanvas.getContext('2d').drawImage(iceImage,-snowCanvas.width,0);
  const snow = photo(snowCanvas);
  snow.wrapS = snow.wrapT = THREE.MirroredRepeatWrapping;
  const lampMap = new THREE.CanvasTexture(map);
  // Leave a hole under the rink so that the ice and plaza both sit exactly at y=0.
  const apron = new THREE.BufferGeometry();
  const apronVertices = [], apronIndices = [];
  for (const [x,z] of [[-1,-1],[-1,1],[1,1],[1,-1]]) {
    const i = apronVertices.length/3, j = (i+2)%8;
    apronVertices.push(32*x,0,24*z,370*x,0,370*z);
    apronIndices.push(i,i+1,j+1,i,j+1,j);
  }
  apron.setAttribute('position',new THREE.Float32BufferAttribute(apronVertices,3));
  apron.setIndex(apronIndices);
  const ground = surface(apron, `
    varying vec2 vGround;
    void main(){
      vGround = position.xz;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
    }`, `
    varying vec2 vGround;
    uniform sampler2D uSnow, uLampMap;

    // Invert x²/(21+d)² + z²/(13.5+d)² = 1 for the concentric road edges.
    float roadOffset(vec2 p){
      float d = max(length(p)-17.25, 0.);
      for(int i=0;i<2;i++){
        vec2 inv = 1./(vec2(21.,13.5)+d);
        vec2 f = p*inv;
        d += .5*(dot(f,f)-1.)/max(dot(f*f,inv),.0001);
        d = max(d,0.);
      }
      return d;
    }
    float stripe(float d,float center,float width,float aa){
      return 1.-smoothstep(-aa,aa,abs(d-center)-width*.5);
    }
    void main(){
      vec2 p = vGround;
      float d = roadOffset(p);
      float aa = max(fwidth(d)*.5,.0001);
      const mat2 turn = mat2(.79863551,.60181502,-.60181502,.79863551);
      float g = .45*texture2D(uSnow,p/23.).g + .55*texture2D(uSnow,turn*p/61.).g;
      vec3 c = mix(vec3(.019,.005,.0088),vec3(.062,.0205,.032),smoothstep(.045,.39,g));
      vec3 road = vec3(.0062,.0024,.0031);
      if (d>39.3 && d<48.2) {
        float angle = atan(p.y/(13.5+d),p.x/(21.+d));
        float dash = smoothstep(-.35,-.10,cos(angle*102.));
        float lanes = stripe(d,41.4,.078,aa)+stripe(d,43.4,.078,aa)+stripe(d,45.4,.078,aa);
        float edges = stripe(d,39.7,.078,aa)+stripe(d,47.6,.078,aa);
        road += vec3(.095,.067,.065)*(dash*lanes+.8*edges);
      }
      c = mix(c,road,smoothstep(39.5-aa,39.5+aa,d));
      c = mix(c,vec3(.0056,.0019,.0027),smoothstep(48.-aa,48.+aa,d));
      c += vec3(1.,.37,.33)*texture2D(uLampMap,p/170.+.5).r;
      gl_FragColor = vec4(c,1.);
    }`, {uniforms:{uSnow:{value:snow},uLampMap:{value:lampMap}}});
  ground.renderOrder = 800;

  // Quads share a foot point in world space, with their offsets applied in view space.
  function cards(positions,offsets,attrs,stride) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    g.setAttribute('offset',new THREE.Float32BufferAttribute(offsets,2));
    g.setAttribute('data',new THREE.Float32BufferAttribute(attrs,stride));
    const indices = [];
    for(let i=0; i<positions.length/3; i+=4) indices.push(i,i+1,i+2,i,i+2,i+3);
    g.setIndex(indices);
    return g;
  }
  const corners = [[0,0],[1,0],[1,1],[0,1]];
  const heads = [], radii = [], colors = [];
  for (const [x,y,z,diam,r,g,b] of halos) {
    for(const [s,t] of corners) {
      heads.push(x,y,z);
      radii.push(s-.5,t-.5);
      colors.push(r,g,b,diam);
    }
  }
  surface(cards(heads,radii,colors,4),`
    attribute vec2 offset;
    attribute vec4 data;
    varying vec2 vOffset;
    varying vec3 vTint;
    void main(){
      vec4 p = modelViewMatrix*vec4(position,1.);
      p.xy += offset*data.w;
      p.z += .2;
      vOffset = offset;
      vTint = data.rgb;
      gl_Position = projectionMatrix*p;
    }`,`
    varying vec2 vOffset;
    varying vec3 vTint;
    void main(){
      float r = length(vOffset);
      float glow = exp(-r*10.)*(1.-smoothstep(.35,.5,r));
      gl_FragColor = vec4(vTint*glow,1.);
    }`, { blending: THREE.AdditiveBlending, transparent:true, depthWrite:false });

  const spruces = [
    [258,165,62],[300,166,46],[322,152,50],[348,150,62],[407,113,27],[300,176,28],
    [118,278,60],[175,275,74],[210,262,32],[85,290,30],[98,314,30],[128,324,24],
    [75,490,52],[58,484,30],[72,612,38],[90,641,46],[121,634,26],[160,714,64],
    [208,758,48],[1008,165,36],[980,136,20],[1057,190,28],[1115,222,42],[1237,290,36],
    [1280,310,64],[1323,326,80],[1250,326,40],[1351,336,32],[1385,326,24],[1372,476,72],
    [1352,452,32],[1392,470,30],[48,640,40],[30,300,40],[1420,300,44],[60,800,44],
    [1400,640,50],[1366,700,34]
  ];
  const feet = [], sizes = [], uvs = [];
  const cam = overviewCamera;
  spruces.forEach(([x,y,pixels], index) => {
    const kind = (index*7)%4;
    const center = [.1367,.38,.63,.8733][kind];
    const top = [209,212,212,249][kind];
    const ray = new THREE.Vector3(x/720-1,1-y/473,.5).unproject(cam).sub(cam.position);
    const foot = cam.position.clone().addScaledVector(ray,-cam.position.y/ray.y);
    const depth = -foot.clone().applyMatrix4(cam.matrixWorldInverse).z;
    const height = 2*depth*pixels/(946*cam.projectionMatrix.elements[5]);
    const width = height*470/(1156-top);
    for(const [s,t] of corners) {
      feet.push(foot.x,.006,foot.z);
      sizes.push((s-.5)*width,t*height);
      uvs.push(center+(s-.5)*470/2048,1-(1156-t*(1156-top))/1360);
    }
  });
  surface(cards(feet,sizes,uvs,2), `
    attribute vec2 offset;
    attribute vec2 data;
    varying vec2 vUv;
    void main(){
      vec4 p = modelViewMatrix * vec4(position,1.);
      p.xy += offset;
      vUv = data;
      gl_Position = projectionMatrix*p;
    }`, `
    uniform sampler2D uSpruces;
    varying vec2 vUv;
    void main(){
      vec3 c = texture2D(uSpruces,vUv).rgb;
      float d = c.g - max(c.r,c.b);
      float alpha = 1.-smoothstep(.06,.30,d);
      if(alpha<.35) discard;
      c.g = min(c.g,max(c.r,c.b)*.96);
      gl_FragColor = vec4(c*vec3(.20,.165,.175),alpha);
    }`, {uniforms:{uSpruces:{value:photo(treeImage)}},alphaToCoverage:true});
  return world;
}


function makePipeline(renderer,scene,camera) {
  const gl = renderer.getContext();
  const hdr = gl.getExtension('EXT_color_buffer_float') ? THREE.HalfFloatType : THREE.UnsignedByteType;
  renderer.autoClear=false;
  renderer.outputColorSpace=THREE.LinearSRGBColorSpace;
  renderer.toneMapping=THREE.NoToneMapping;
  renderer.setClearColor(0,1);
  const triangle = new THREE.BufferGeometry();
  triangle.setAttribute('position',new THREE.Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
  const eye = new THREE.Camera();
  const quad = new THREE.Mesh(triangle);
  quad.frustumCulled=false;
  const uniforms={
    src:{value:null}, halo:{value:null}, stepUV:{value:new THREE.Vector2()},
    first:{value:0}, alpha:{value:1}, blur:{value:0}, upright:{value:0}, interior:uni.uInside,
    margins:{value:new THREE.Vector2()}
  };
  const makePass=(name,code,blend=THREE.NoBlending)=> new THREE.ShaderMaterial({
    name,uniforms,depthTest:false,depthWrite:false,transparent:blend!==THREE.NoBlending,blending:blend,
    vertexShader:`
      varying vec2 v;
      void main(){v=.5+.5*position.xy;gl_Position=vec4(position,1.);}`,
    fragmentShader:`
      varying vec2 v;
      uniform sampler2D src,halo;
      uniform vec2 stepUV,margins;
      uniform float first,alpha,blur,upright,interior;
      `+code
  });
  const historyPass = makePass('Running mean',`
    void main(){gl_FragColor=vec4(texture2D(src,v).rgb,alpha);}`,THREE.NormalBlending);
  const downPass = makePass('Threshold and reduce',`
    void main(){
      vec2 s=stepUV*.5;
      vec3 c=(texture2D(src,v-s).rgb+texture2D(src,v+s).rgb+
              texture2D(src,v+vec2(s.x,-s.y)).rgb+texture2D(src,v+vec2(-s.x,s.y)).rgb)*.25;
      if(first>.5) c*=smoothstep(.55,1.5,max(c.r,max(c.g,c.b)));
      gl_FragColor=vec4(c,1.);
    }`);
  const upPass = makePass('Spread bloom',`
    void main(){
      vec2 s=stepUV*.57;
      vec3 c=texture2D(src,v-s).rgb + texture2D(src,v+s).rgb
             +texture2D(src,v+vec2(s.x,-s.y)).rgb+texture2D(src,v+vec2(-s.x,s.y)).rgb;
      gl_FragColor=vec4(c*.25,1.);
    }`,THREE.AdditiveBlending);
  const finalPass = makePass('Flight and display',`
    float noise(vec2 p){return fract(52.982154*fract(dot(p,vec2(.06711056,.00583715))));}
    vec3 srgb(vec3 c){
      return mix(12.92*c,1.055*pow(max(c,vec3(0.)),vec3(1./2.4))-.055,step(vec3(.0031308),c));
    }
    void main(){
      vec2 q=v-.5;
      float n=noise(gl_FragCoord.xy);
      vec3 c=vec3(0.);
      if(blur>.0001) {
        for(int i=0;i<12;i++) c+=texture2D(src,v-q*blur*(float(i)+n)/12.).rgb;
        c/=12.;
      } else c=texture2D(src,v).rgb;
      c+=texture2D(halo,v).rgb*(.075+1.1*blur);
      c*=1.-.42*pow(dot(q,q)*2.,1.25);
      float base=(1.-smoothstep(.32*margins.x,margins.x,v.y))*mix(.78,.90,upright);
      float top=(1.-smoothstep(0.,margins.y,1.-v.y))*.80;
      c=1.-exp(-1.5*max(vec3(0.),c));
      c=mix(c,c*c*(3.-2.*c),.22);
      gl_FragColor=vec4(srgb(c)*(1.-interior*max(base,top))+(n-.5)/255.,1.);
    }`);
  function target(w,h,samples=0) {
    return new THREE.WebGLRenderTarget(Math.max(1,Math.round(w)),Math.max(1,Math.round(h)),{
      type:hdr,depthBuffer:!!samples,stencilBuffer:false,samples,
      minFilter:THREE.LinearFilter,magFilter:THREE.LinearFilter,generateMipmaps:false,
      resolveDepthBuffer:false,resolveStencilBuffer:false
    });
  }
  function pass(material,source,dest) {
    uniforms.src.value=source.texture;
    uniforms.stepUV.value.set(1/source.width,1/source.height);
    quad.material=material;
    renderer.setRenderTarget(dest);
    renderer.render(quad,eye);
  }
  let still, moving, history, levels=[], dimensions, msPerMP;
  function sizeFor(mp,count) {
    const {w,h,dpr}=dimensions;
    const scale=Math.min(Math.sqrt(mp*1e6/(w*h)),dpr);
    return target(w*scale,h*scale,count);
  }
  function allocate(viewport,benchmark=false) {
    for(const rt of [still,moving,history,...levels]) rt?.dispose();
    dimensions=viewport;
    const {w,h,tall,aspect}=viewport;
    uniforms.upright.value=+tall;
    uniforms.margins.value.set(tall?clamp(268/h,.30,.49):clamp(118/h,.17,.41),
                               tall?clamp(185/h,.22,.34):clamp(94/h,.16,.31));
    const floorMP=Math.min(3,w*h/1e6);
    still=sizeFor(benchmark?1.05:Math.max(floorMP,clamp(45/msPerMP,1.1,4.8)),4);
    moving=benchmark?null:sizeFor(clamp(11.5/msPerMP,.55,4),2);
    history=target(still.width,still.height);
    levels=Array.from({length:6},(_,i)=>target(460*aspect/2**i,460/2**i));
  }
  function halton(i,b) {
    let x=0,f=1;
    for(;i>0;i=Math.floor(i/b)) {f/=b;x+=f*(i%b)}
    return x;
  }
  function draw(view,dynamic,sample,blur) {
    const surface=dynamic?moving:still;
    const {width:w,height:h}=surface;
    if(canvas.width!==w||canvas.height!==h) renderer.setSize(w,h,false);
    setCamera(camera,view,dimensions, sample?(halton(sample,2)-.5)*2/w:0, sample?(halton(sample,3)-.5)*2/h:0);
    renderer.setRenderTarget(surface);
    renderer.clear(true,true,false);
    renderer.render(scene,camera);
    let source=surface;
    if(!dynamic) {
      uniforms.alpha.value=1/(1+sample);
      pass(historyPass,surface,history);
      source=history;
    }
    for(let i=0;i<levels.length;i++) {
      uniforms.first.value=+(i===0);
      pass(downPass,i?levels[i-1]:source,levels[i]);
    }
    for(let i=levels.length-1;i>0;--i) pass(upPass,levels[i],levels[i-1]);
    uniforms.halo.value=levels[0].texture;
    uniforms.blur.value=blur;
    pass(finalPass,source,null);
  }
  // Synchronize the four measurements only at startup. No readbacks in a flight.
  async function prepare(viewport,view) {
    allocate(viewport,true);
    const pixel=new Uint8Array(4);
    const sync=()=>gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
    const frame=()=>new Promise(requestAnimationFrame);
    draw(view,false,0,0);
    sync();
    const times=[];
    for(let i=0;i<4;i++) {
      await frame();
      const t=performance.now();
      draw(view,false,i+1,0);
      sync();
      times.push(performance.now()-t);
    }
    times.sort((a,b)=>a-b);
    msPerMP=Math.max(1,(times[1]+times[2])*.5*1e6/(still.width*still.height));
    allocate(viewport);
    draw(view,true,0,0);
  }
  return {draw,prepare,resize:allocate};
}



function navigate(arena,pipeline,initial) {
  const {blocks} = arena;
  const nav=$('#nav'), cta=$('#cta'), panel=$('#panel'), rows=$('#rows');
  const hint=$('#hint'), what=$('#what'), title=$('h1'), match=$('#match');
  const tags=[...document.querySelectorAll('.tag')];
  const held = new Set();
  const look={x:0,y:0,tx:0,ty:0,vx:0,vy:0};
  let port=initial, state='overview', remembered=null, seat=null, hotBlock=null, hotSeat=null;
  let flight=null, pending=null, press=null, dragged=false, activeTag=0, hoverKey='';
  let scheduled=0, lastTime=0, sample=0, frames=0, lastView=null, dirty=true;
  const picker=new THREE.PerspectiveCamera(), ray=new THREE.Ray(), hit=new THREE.Vector3();
  const fullName=b=>b.name+', '+tiers[b.tier];
  const rate=b=>b.free+' seats from $'+b.price;
  const seatName=s=>'Row '+s.row+', seat '+s.num;
  const costs=tiers.map((tier,i)=>tier+' from $'+Math.min(...blocks.filter(b=>b.tier===i).map(b=>b.price))).join(', ');
  const reduced=()=>reduceMotion.matches;
  function fade(el) {
    if(!reduced()) {
      el.getAnimations().filter(a=>a.id==='swap').forEach(a=>a.cancel());
      el.animate([{opacity:0},{opacity:1}],{id:'swap',duration:100,easing:'linear'});
    }
  }
  function text(element,content) {
    if(element.textContent===content) return false;
    element.textContent=content;
    return true;
  }
  function updateUI() {
    const aerial=state==='overview', seated=state==='seat';
    const b=aerial?hotBlock||remembered:remembered;
    const number=b?String(b.number):'';
    const name=seated?seatName(seat):b?fullName(b):'Choose a section';
    const line=seated?fullName(b):!b?costs:rate(b)+(aerial?'':'. '+perks[b.tier]);
    const tip=seated?(dragged?'':'Drag to look around'):aerial?'':'Choose a free seat';
    const reserved=seated&&held.has(seat.id);
    const label=seated?(reserved?'Seat held for you':'Buy this seat'):
      aerial?(remembered&&(!hotBlock||hotBlock===remembered)?'See the seats':''):(seat?'See the view':'');
    const second=seated?'$'+seat.price:!aerial&&seat?seatName(seat):'';
    const navText=aerial?'Section list':seated?'Section '+number:'All sections';
    body.dataset.state=state;
    if(text(nav.lastElementChild,navText)) fade(nav);
    if(aerial) {
      nav.setAttribute('aria-controls','panel');
      nav.setAttribute('aria-expanded',String(!panel.inert));
    } else {
      nav.removeAttribute('aria-expanded');
      nav.removeAttribute('aria-controls');
    }
    $('#no').hidden=!number;
    if([text($('#no'),number),text($('#name'),name),text($('#line'),line)].some(Boolean)) fade(what);
    hint.hidden=!tip;
    if(text(hint,tip)&&tip) fade(hint);
    cta.hidden=!label;
    if([text(cta.firstElementChild,label),text(cta.lastElementChild,second)].some(Boolean)&&label) fade(cta);
    if(seated) cta.setAttribute('aria-pressed',String(reserved));
    else cta.removeAttribute('aria-pressed');
  }

  function targetView() {
    if(state==='overview') return fromOrbit(overview(port));
    if(state==='section') return fromOrbit(sectionView(remembered,port));
    return seatView(seat,port,look.x,look.y);
  }
  function resetPicking() { setCamera(picker,targetView(),port) }
  function project(p) {
    const v=p.clone().project(picker);
    return {x:(1+v.x)*port.w/2,y:(1-v.y)*port.h/2,z:v.z};
  }
  function seatPoint(s) {
    return new THREE.Vector3(s.x+.10*s.nx,s.y+.615,s.z+.10*s.nz);
  }
  function blockAt(x,y) {
    const world=new THREE.Vector3(2*x/port.w-1,1-2*y/port.h,.5).unproject(picker);
    ray.set(picker.position,world.sub(picker.position).normalize());
    let nearest=Infinity, found=null;
    for(const b of blocks) {
      for(const [a,c,d,e] of b.quads) {
        if(ray.intersectTriangle(a,c,d,false,hit)||ray.intersectTriangle(a,d,e,false,hit)) {
          const d2=hit.distanceToSquared(ray.origin);
          if(d2<nearest) {nearest=d2;found=b}
        }
      }
    }
    return found;
  }
  function freeAt(x,y,touch) {
    let min=(touch?30:20)**2, found=null;
    for(const s of remembered.seats) if(s.free) {
      const p=project(seatPoint(s)), d=(p.x-x)**2+(p.y-y)**2;
      if(d<=min&&p.z<1&&p.z>-1) {min=d;found=s}
    }
    return found;
  }
  function blockAnchor(b) {
    if(b.tier!==1)return project(b.center);
    // The club sits under a cantilever. Point to its exposed front rows.
    const lip=b.center.clone().addScaledVector(b.normal,-2.48);
    lip.y-=1.36;
    for(const t of [0,.25,.5,.75,.90,.965]){
      const p=project(b.center.clone().lerp(lip,t));
      if(blockAt(p.x,p.y)===b)return p;
    }
    return project(lip);
  }
  function showTag(b,s) {
    const key=b?'b'+b.id:s?'s'+s.id:'';
    if(key===hoverKey) return;
    hoverKey=key;
    tags[activeTag].classList.remove('shown');
    if(!key) return;
    const tag=tags[activeTag^=1];
    tag.className='tag'+(s?' seat':'');
    text(tag.querySelector('b'),b?b.number+'':'');
    text(tag.querySelector('span'),s?seatName(s):fullName(b));
    text(tag.querySelector('p'),s?'$'+s.price:rate(b));
    const p=s?project(seatPoint(s)):blockAnchor(b);
    const w=tag.offsetWidth;
    const left=clamp(p.x-w/2,8,port.w-w-8);
    let y=p.y-tag.offsetHeight-(s?7:0);
    const overlaps=element=>{
      const r=element.getBoundingClientRect();
      return left<r.right+6&&left+w>r.left-6&&y<r.bottom+5&&p.y>r.top;
    };
    if(y<8||overlaps(title)||overlaps(match)||overlaps(nav)) {
      tag.classList.add('below');
      y=p.y+10;
    }
    tag.style.transform='translate3d('+Math.round(left)+'px,'+Math.round(clamp(y,8,port.h-8-tag.offsetHeight))+'px,0)';
    tag.classList.add('shown');
  }
  function pointAt(b=null,s=null,withTag=true) {
    const changed=b!==hotBlock || s!==hotSeat;
    hotBlock=b; hotSeat=s;
    if(b) uni.uHover.value[b.id]=1;
    uni.uSeat.value=s?s.id:-1;
    canvas.style.cursor=b||s?'pointer':'';
    if(withTag) showTag(b,s); else showTag(null,null);
    if(changed) {updateUI(); invalidate()}
  }
  function onPoint(x,y,touch=false) {
    if(flight||!panel.inert||state==='seat') return;
    if(state==='overview') pointAt(blockAt(x,y));
    else pointAt(null,freeAt(x,y,touch));
  }

  function list(open,restore=true) {
    panel.inert=!open;
    nav.setAttribute('aria-expanded',String(open));
    pointAt();
    for(const el of [nav,canvas,cta]) el.inert=open;
    if(open) $('#close').focus({preventScroll:true});
    else if(restore) canvas.focus({preventScroll:true});
  }
  for(const [i,tier] of tiers.entries()) {
    const group=document.createElement('div'), heading=document.createElement('h3');
    heading.textContent=tier;
    group.append(heading);
    for(const b of blocks.filter(b=>b.tier===i)) {
      const row=document.createElement('button');
      row.type='button';
      row.innerHTML='<b>'+b.number+'</b><span>'+b.name+'</span><span>'+b.free+' from $'+b.price+'</span>';
      row.addEventListener('pointerenter',()=>{if(!flight&&!panel.inert)pointAt(b,null,false)});
      row.addEventListener('focus',()=>{if(!flight&&!panel.inert)pointAt(b,null,false)});
      row.addEventListener('click',()=>{list(false);go({to:'section',block:b})});
      group.append(row);
    }
    rows.append(group);
  }
  rows.addEventListener('pointerleave',()=>pointAt());
  $('#close').addEventListener('click',()=>list(false));
  document.addEventListener('pointerdown',e=>{
    if(!panel.inert&&!panel.contains(e.target)){
      e.preventDefault();e.stopPropagation();
      list(false);
    }
  },true);

  function go(action) {
    if(flight) {pending=action;return}
    if(action.to==='open') {list(true);return}
    if(action.to==='hold') {
      if(state!=='seat')return;
      if(held.has(seat.id))held.delete(seat.id);else held.add(seat.id);
      updateUI();
      return;
    }
    if(action.to==='back') {
      if(state==='overview')return;
      action={to:state==='seat'?'section':'overview',block:remembered};
    }
    if(action.to==='section'&&state==='seat'&&action.block!==remembered) {
      pending=action;
      action={to:'section',block:remembered};
    }
    const from=state, old=remembered;
    const to=action.to;
    if(to===from&&(to!=='section'||old===action.block))return;
    const duration=to==='overview'?1.07:from==='seat'?1.10:1.13;
    pointAt();
    if(to==='seat') {
      seat=action.seat;
      Object.assign(look,{x:0,y:0,tx:0,ty:0,vx:0,vy:0});
      dragged=false;
    }
    if(to==='section') {
      if(old!==action.block)seat=null;
      remembered=action.block;
      arena.setNear(remembered);
    }
    state=to;
    uni.uChosen.value=remembered.id;
    flight={from,to,old,start:performance.now(),duration,look:{x:look.x,y:look.y}};
    updateUI();
    resetPicking();
    canvas.focus({preventScroll:true});
    if(reduced()) finishFlight();
    invalidate();
  }
  function finishFlight() {
    flight=null;
    if(state==='overview') arena.setNear(null);
    uni.uSelection.value=+(state==='section');
    uni.uInside.value=+(state!=='overview');
    if(state==='overview')uni.uChosen.value=-1;
    resetPicking();
    if(pending) {
      const action=pending;
      pending=null;
      go(action);
    }
  }
  function duringFlight(now) {
    const {from,to,old,start,duration,look:angles}=flight;
    const t=clamp((now-start)/(duration*1000));
    if(t>=1||reduced()) {
      finishFlight();
      return flight?duringFlight(now):targetView();
    }
    const section=sectionView(remembered,port);
    if(from==='seat'||to==='seat') {
      const u=to==='seat'?t:1-wayBack(t);
      uni.uSelection.value=1-smooth((u-.53)/.31);
      return seatFlight(section,seatView(seat,port),u,angles);
    }
    const toOverview=to==='overview', q=toOverview?1-ease(t):ease(t);
    uni.uSelection.value=toOverview?1-smooth(t*duration/.45):smooth(t*duration/.16);
    if(from==='section'&&!toOverview) return orbitFlight(sectionView(old,port),section,q,true);
    uni.uInside.value=smooth((q-.42)/.53);
    return orbitFlight(overview(port),section,q);
  }
  function spring(dt) {
    let moving=false;
    for(const a of ['x','y']) {
      const key='v'+a, target=look['t'+a];
      const delta=look[a]-target, speed=look[key], w=9.5;
      if(reduced()||Math.abs(delta)+Math.abs(speed)<.000025) {
        look[a]=target;look[key]=0;continue;
      }
      const c=speed+w*delta, decay=Math.exp(-w*dt);
      look[a]=target+(delta+c*dt)*decay;
      look[key]=(speed-c*w*dt)*decay;
      moving=true;
    }
    return moving;
  }
  function turnHead(dx,dy) {
    look.tx=clamp(look.tx+dx,-1,1);
    look.ty=clamp(look.ty+dy,-.34,.30);
    if(!dragged){dragged=true;updateUI()}
    invalidate();
  }
  function enqueue() {
    if(!scheduled) scheduled=requestAnimationFrame(render);
  }
  function invalidate() {dirty=true; sample=0; enqueue()}
  function render(now) {
    scheduled=0;
    const dt=clamp((now-lastTime)*.001,.001,.1);
    lastTime=now;
    const springing=!flight&&state==='seat'&&spring(dt);
    const view=flight?duringFlight(now):targetView();
    let fading=false;
    const h=uni.uHover.value;
    for(let i=0;i<h.length;i++)if(h[i]&&hotBlock?.id!==i){
      h[i]=reduced()?0:h[i]*Math.exp(-dt/.085);
      if(h[i]<.002)h[i]=0;else fading=true;
    }
    const dynamic=!!flight||springing;
    let blur=0;
    if(flight&&lastView){
      const scale=Math.max(10,view.pos.length());
      const distance=lastView.pos.distanceTo(view.pos)/scale;
      const angle=Math.hypot(short(view.yaw-lastView.yaw),view.pitch-lastView.pitch);
      blur=clamp((distance+.8*angle)*.018/dt,0,.16);
    }
    if(dirty||dynamic||fading)sample=0;
    pipeline.draw(view,dynamic,sample,blur);
    lastView=view;
    dirty=false;
    if(++frames===14) body.classList.remove('loading');
    if(dynamic||fading)sample=0;
    else ++sample;
    if(dynamic||fading||sample<=24||frames<14)enqueue();
  }

  nav.addEventListener('click',()=>go({to:state==='overview'?'open':'back'}));
  cta.addEventListener('click',()=>{
    if(state==='seat')go({to:'hold'});
    else if(state==='overview')go({to:'section',block:remembered});
    else go({to:'seat',seat});
  });
  canvas.addEventListener('pointerdown',e=>{
    if(!e.isPrimary||e.button!==0)return;
    canvas.focus({preventScroll:true});
    canvas.setPointerCapture(e.pointerId);
    press={x:e.clientX,y:e.clientY,lx:e.clientX,ly:e.clientY,id:e.pointerId,moved:false,canDrag:state==='seat'&&!flight};
    if(press.canDrag)canvas.classList.add('drag');
  });
  canvas.addEventListener('pointermove',e=>{
    if(!e.isPrimary)return;
    const x=e.clientX,y=e.clientY;
    if(press&&press.id===e.pointerId) {
      if(Math.hypot(press.x-x,press.y-y)>9)press.moved=true;
      if(press.canDrag&&state==='seat'&&!flight) {
        const f=(port.tall?70:54)*rad/port.h*1.55;
        if(x!==press.lx||y!==press.ly)turnHead((press.lx-x)*f,(y-press.ly)*.7*f);
        press.lx=x;press.ly=y;
      }
    }
    if(e.pointerType!=='touch'||press)onPoint(x,y,e.pointerType==='touch');
  });
  function release() {press=null;canvas.classList.remove('drag')}
  canvas.addEventListener('pointerup',e=>{
    if(!press||press.id!==e.pointerId)return;
    const x=e.clientX,y=e.clientY;
    const tap=!press.moved&&Math.hypot(press.x-x,press.y-y)<=9;
    release();
    if(!tap)return;
    if(state==='overview') {
      const b=blockAt(x,y);
      if(b)go({to:'section',block:b});
    } else if(state==='section') {
      const s=freeAt(x,y,e.pointerType==='touch');
      if(s)go({to:'seat',seat:s});
    }
  });
  canvas.addEventListener('pointercancel',release);
  canvas.addEventListener('lostpointercapture',release);
  canvas.addEventListener('pointerleave',()=>{if(!press)pointAt()});
  function arrow(key) {
    const dx=key==='ArrowRight'?1:key==='ArrowLeft'?-1:0;
    const dy=key==='ArrowUp'?1:key==='ArrowDown'?-1:0;
    if(state==='seat') {turnHead(dx*.16,dy*.10);return}
    if(state==='overview'){
      const old=hotBlock||remembered;
      const i=old?(old.i+dx+28)%28:0;
      const tier=old?clamp(old.tier+dy,0,2):dy>0?1:0;
      pointAt(blocks[tier*28+i]);
      return;
    }
    const options=remembered.seats.filter(s=>s.free);
    const start=hotSeat||seat;
    if(!start){pointAt(null,options[0]);return}
    const p=project(seatPoint(start));
    let best, score=Infinity;
    for(const s of options) {
      const a=project(seatPoint(s)), x=a.x-p.x, y=s.row-start.row;
      if(dx&&(y!==0||x*dx<=0))continue;
      if(dy&&y*dy<=0)continue;
      const cost=Math.abs(y)*port.w+Math.abs(x);
      if(cost<score) {best=s;score=cost}
    }
    if(!best&&dx)best=options[(options.indexOf(start)+dx+options.length)%options.length];
    pointAt(null,best||start);
  }
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape') {
      e.preventDefault();
      if(!panel.inert)list(false); else if(!e.repeat)go({to:'back'});
      return;
    }
    if(e.target!==canvas||!panel.inert||e.altKey||e.ctrlKey||e.metaKey)return;
    if(e.key.startsWith('Arrow')) {
      e.preventDefault();
      if(!flight)arrow(e.key);
    } else if(e.key==='Enter'&&!e.repeat) {
      e.preventDefault();
      if(state==='overview'&&(hotBlock||remembered))go({to:'section',block:hotBlock||remembered});
      else if(state==='section'&&(hotSeat||seat))go({to:'seat',seat:hotSeat||seat});
    }
  });
  let resizeTimer;
  function resize() {
    port=screen();
    pointAt();
    pipeline.resize(port);
    resetPicking();
    invalidate();
  }
  addEventListener('resize',()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(resize,60)});
  reduceMotion.addEventListener('change',invalidate);
  resetPicking();
  updateUI();
  if(port.w!==innerWidth||port.h!==innerHeight)resize(); else invalidate();
}



function loadPhoto(path) {
  return new Promise((resolve,reject)=>{
    const image=new Image();
    image.crossOrigin='anonymous';
    image.onload=()=>resolve(image);
    image.onerror=()=>reject(new Error('Could not load '+path));
    image.src=path;
  });
}
function unavailable(error) {
  body.classList.add('fallback');
  body.classList.remove('loading');
  $('#nav').disabled=true;
  if(error) console.warn('Norden Ice Hall',error);
}
async function start() {
  const gl = canvas.getContext('webgl2',{alpha:false,antialias:false,powerPreference:'high-performance'});
  if(!gl) return unavailable();
  canvas.addEventListener('webglcontextlost',event=>{event.preventDefault();unavailable()});
  canvas.addEventListener('webglcontextrestored',()=>location.reload());
  const [engine,iceImage,treeImage]=await Promise.all([
    import('three'),loadPhoto('assets/ice-snow.webp'),loadPhoto('assets/spruces.webp'),
    document.fonts.load('400 74px "Bebas Neue"'),document.fonts.load('400 16px "Instrument Sans"'),
    document.fonts.load('600 16px "Instrument Sans"')
  ]);
  THREE=engine;
  await document.fonts.ready;
  const renderer=new THREE.WebGLRenderer({canvas,context:gl,alpha:false,antialias:false});
  const scene=new THREE.Scene(), camera=new THREE.PerspectiveCamera();
  const arena=buildSeating(scene,uni);
  buildBowl(scene,uni,arena,iceImage);
  const reference=screen(1440,946);
  const aerial=setCamera(new THREE.PerspectiveCamera(),fromOrbit(overview(reference)),reference);
  buildWorld(scene,uni,arena,iceImage,treeImage,aerial);
  const pipeline=makePipeline(renderer,scene,camera);
  const viewport=screen(), view=fromOrbit(overview(viewport));
  setCamera(camera,view,viewport);
  arena.setNear(arena.blocks[32]);
  await renderer.compileAsync(scene,camera);
  await pipeline.prepare(viewport,view);
  arena.setNear(null);
  navigate(arena,pipeline,viewport);
}
start().catch(unavailable);
