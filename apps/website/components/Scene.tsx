'use client';

import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { stage } from '@/lib/stage';

/*
 * The 3D centrepiece: order flow leaves several venues, sweeps in across the floor,
 * winds together and rises as one column. Thousands of hairlines with pulses running
 * along them. The venues are abstract (no names, no count claim), and this is a scene,
 * not the Flume mark: the brand book keeps the mark flat.
 *
 * Further down the page the same scene becomes a figure for each callout: two of the
 * venues stay lit as "book A" and "book B", and stage.pick / slice / kill / gauge show
 * what the callout says (see lib/stage.ts).
 */

// Where each venue sits on the floor: [angle in degrees, distance from the centre, book].
// Book 1 = A, 2 = B (the cheaper one in the figures), 0 = the rest.
// The tag anchors in app/page.tsx sit on A, B and the gate, so keep the two in step.
// The sector facing the camera stays open: that is where the headline sits.
const VENUES = [
  [-168, 10.5, 0],
  [-128, 9, 1],
  [-92, 11, 0],
  [-56, 9.5, 2],
  [-18, 10.5, 0],
  [8, 9, 0],
  [178, 10, 0],
];
const SEGMENTS = 96; // points per strand
const GATE = 3.2; // radius of the risk gate every flow crosses
const GAUGE_STEPS = 180;

const VERT = /* glsl */ `
  attribute float aT;     // 0 = at the venue, 1 = top of the column
  attribute vec4 aSeed;   // x: venue angle, y: place across the bundle (-1..1), z: random, w: venue distance
  attribute float aBook;  // 0 = other venue, 1 = book A, 2 = book B
  uniform float uTime;
  uniform float uLight;
  uniform float uWarp;    // 1 = the strands open into a tunnel the camera flies through
  uniform float uFocus;
  uniform float uPick;
  uniform float uSlice;
  uniform float uKill;
  varying float vT;
  varying float vAlpha;
  varying vec3 vColor;
  varying vec2 vFlow;     // x: pulse phase, y: pulse speed
  varying vec3 vMode;     // x: an order runs out along this strand, y: it carries slices, z: pulses alive

  void main() {
    float t = aT;
    float k = 1.0 - t;
    float rnd = aSeed.z;
    float rnd2 = fract(rnd * 91.7);
    float rnd3 = fract(rnd * 337.3);

    // Spire: flat and wide at the venues, winding tighter, then straight up as one braid
    float rc = 0.14 + 0.26 * rnd2;
    float r = rc + (aSeed.w - rc) * k * k * k;
    float ang = aSeed.x + aSeed.y * 0.2 + 2.6 * t * t + 14.0 * pow(t, 6.0);
    float y = 0.14 + 0.45 * (1.0 - smoothstep(0.0, 0.1, t)) + 0.9 * t * t + 13.0 * pow(t, 4.0)
      + (rnd3 - 0.5) * 0.5 * k;
    vec3 spire = vec3(cos(ang) * r, y, sin(ang) * r);
    spire.xz += 0.06 * k * vec2(sin(t * 11.0 + rnd * 40.0 + uTime * 0.6), cos(t * 9.0 + rnd * 23.0 + uTime * 0.5));

    // Tunnel: the same strands laid out along x, around the camera
    float a2 = rnd2 * 6.2832;
    float r2 = 3.2 + 5.5 * rnd3;
    vec3 tunnel = vec3(mix(-18.0, 18.0, t), 0.3 + abs(sin(a2)) * r2, cos(a2) * r2);

    float w = smoothstep(rnd * 0.35, 0.65 + rnd * 0.35, uWarp); // strands peel off one after another
    vec4 mv = modelViewMatrix * vec4(mix(spire, tunnel, w), 1.0);
    gl_Position = projectionMatrix * mv;
    float d = -mv.z;

    float book = step(0.5, aBook);
    float bookB = step(1.5, aBook);
    float lit = bookB * max(uPick, uSlice); // the chosen book is cyan from end to end

    vec3 ink = mix(vec3(0.957, 0.965, 0.976), vec3(0.039, 0.051, 0.071), uLight);
    vec3 cyan = vec3(0.0, 0.831, 1.0);
    // Titanium at the venues, cyan once the flows are one. In the tunnel every other strand is cyan.
    vColor = mix(ink, cyan, max(mix(smoothstep(0.3, 0.72, t), step(0.5, rnd3), uWarp), lit));

    vT = t;
    vFlow = vec2(rnd * 7.0, 0.1 + 0.16 * rnd2);
    vMode = vec3(bookB * uPick, book * uSlice, 1.0 - uKill);
    vAlpha = smoothstep(0.0, 0.03, t) * (1.0 - smoothstep(0.9, 1.0, t)) * mix(0.3, 1.0, rnd2)
      * smoothstep(0.4, 2.5, d) * (1.0 - smoothstep(mix(34.0, 6.0, uWarp), mix(60.0, 17.0, uWarp), d))
      * mix(1.0, 0.35, abs(aSeed.y))
      * mix(1.0, 0.5, smoothstep(0.45, 0.8, t)) // the column is dense: let its braid show
      * mix(1.0, 0.02, uFocus * (1.0 - book))  // a figure is about two books: the rest step back
      * mix(1.0, 0.45, uPick * (book - bookB)) // so does the dearer book
      * mix(1.0, 0.7, uKill);
  }
`;

const FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uWarp;
  varying float vT;
  varying float vAlpha;
  varying vec3 vColor;
  varying vec2 vFlow;
  varying vec3 vMode;

  void main() {
    // Prices come in: a bright head with a tail, running towards the column
    float inward = pow(fract(vT * 3.0 - uTime * vFlow.y + vFlow.x), 10.0);
    // An order goes out: the same, running back to the venue
    float outward = pow(fract(-vT * 2.0 - uTime * 0.25 + vFlow.x), 6.0);
    // Slices: every strand in step, so the ribbon carries evenly spaced bars
    float slices = 0.5 * smoothstep(0.5, 0.56, fract(-vT * 9.0 - uTime * 0.3));
    float pulse = mix(mix(inward, outward, vMode.x), slices, vMode.y) * vMode.z;
    // With the pulses gone (Kill) the strands stay as still, faint lines
    gl_FragColor = vec4(vColor, vAlpha * (mix(0.06, 0.03, uWarp) + 0.05 * vMode.x + 0.07 * (1.0 - vMode.z) + pulse));
  }
`;

export default function Scene() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    } catch {
      return; // no WebGL: the page keeps its flat obsidian ground
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    document.documentElement.classList.add('gl'); // the tags pinned to the scene may show

    const DARK = new THREE.Color('#0A0D12');
    const LIGHT = new THREE.Color('#F4F6F9');
    const CYAN = new THREE.Color('#00D4FF');
    const GRID_DARK = new THREE.Color('#1D2533');
    const GRID_LIGHT = new THREE.Color('#CBD2DC');
    const TRACK_DARK = new THREE.Color('#2A3649');
    const TRACK_LIGHT = new THREE.Color('#A9B4C6');
    const NODE_DARK = new THREE.Color('#2A3649');
    const NODE_LIGHT = new THREE.Color('#FFFFFF');
    const bg = DARK.clone();
    const scene = new THREE.Scene();
    const fog = new THREE.Fog(bg, 16, 52); // Fog copies the colour, so it is updated alongside bg
    scene.background = bg;
    scene.fog = fog;
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 140);

    scene.add(new THREE.HemisphereLight('#ffffff', '#5a6475', 1.5));
    const sun = new THREE.DirectionalLight('#ffffff', 1.6);
    sun.position.set(4, 8, 5);
    scene.add(sun);

    const lines = (points: number[], material: THREE.LineBasicMaterial) =>
      new THREE.LineSegments(
        new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points, 3)),
        material,
      );

    // Grid floor
    const g: number[] = [];
    for (let i = -44; i <= 44; i += 2) g.push(-44, 0, i, 44, 0, i, i, 0, -44, i, 0, 44);
    const gridMat = new THREE.LineBasicMaterial();
    const grid = lines(g, gridMat);
    scene.add(grid);

    // The risk gate: a dashed ring on the floor. It is the track of the gauge, so it only shows with it
    const c: number[] = [];
    const at = (a: number) => [Math.cos(a) * GATE, 0.01, Math.sin(a) * GATE];
    for (let i = 0; i < 180; i += 2) c.push(...at((i / 180) * 6.2832), ...at(((i + 1) / 180) * 6.2832));
    const trackMat = new THREE.LineBasicMaterial({ transparent: true });
    const track = lines(c, trackMat);
    scene.add(track);

    // The gauge: a band that fills the gate from the point nearest the viewer, round by the right
    const gaugeMat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false });
    const gauge = new THREE.Mesh(
      new THREE.RingGeometry(GATE - 0.05, GATE + 0.05, GAUGE_STEPS, 1, -Math.PI / 2).rotateX(-Math.PI / 2),
      gaugeMat,
    );
    gauge.position.y = 0.03;
    scene.add(gauge);

    // Venues: a small stepped stack where each flow starts. One material per role, so the
    // other venues can step back and book B can light up. The fourth is the trader's plate.
    const nodeGeo = new THREE.BoxGeometry(1.5, 0.1, 1.5);
    const nodeMats = [0, 1, 2, 3].map(() => new THREE.MeshLambertMaterial({ transparent: true }));
    const m4 = new THREE.Matrix4();
    const q4 = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const nodes = VENUES.map(([deg, radius, book]) => {
      const a = THREE.MathUtils.degToRad(deg);
      const mesh = new THREE.InstancedMesh(nodeGeo, nodeMats[book], 3);
      for (let level = 0; level < 3; level++) {
        const s = 1 - level * 0.16;
        m4.compose(
          new THREE.Vector3(Math.cos(a) * radius, 0.05 + level * 0.2, Math.sin(a) * radius),
          q4.setFromAxisAngle(up, -a),
          new THREE.Vector3(s, 1, s),
        );
        mesh.setMatrixAt(level, m4);
      }
      scene.add(mesh);
      return mesh;
    });

    // The trader's side: one plate at the foot of the column, turned so it reads apart from the venues.
    // It is what the figures call "your order", so it only shows in a figure
    const plate = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.1, 2.6), nodeMats[3]);
    plate.position.y = 0.05;
    plate.rotation.y = Math.PI / 4;
    scene.add(plate);

    // Order flow: one line strip, drawn once per strand.
    // Strands per venue follow the canvas width in device pixels, so the ribbons keep the same weave at every size
    const per = Math.round(THREE.MathUtils.clamp((window.innerWidth * renderer.getPixelRatio()) / 7.5, 110, 380));
    const seed = new Float32Array(VENUES.length * per * 4);
    const books = new Float32Array(VENUES.length * per);
    VENUES.forEach(([deg, radius, book], v) => {
      for (let j = 0; j < per; j++) {
        const i = (v * per + j) * 4;
        seed[i] = THREE.MathUtils.degToRad(deg);
        seed[i + 1] = ((Math.random() + Math.random() + Math.random()) * 2) / 3 - 1; // bell curve: dense in the middle
        seed[i + 2] = Math.random();
        seed[i + 3] = radius;
        books[v * per + j] = book;
      }
    });
    const flowGeo = new THREE.InstancedBufferGeometry();
    flowGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((SEGMENTS + 1) * 3), 3));
    flowGeo.setAttribute(
      'aT',
      new THREE.BufferAttribute(
        new Float32Array(SEGMENTS + 1).map((_, i) => i / SEGMENTS),
        1,
      ),
    );
    flowGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4));
    flowGeo.setAttribute('aBook', new THREE.InstancedBufferAttribute(books, 1));
    flowGeo.instanceCount = VENUES.length * per;
    const uniforms = {
      uTime: { value: 0 },
      uLight: { value: 0 },
      uWarp: { value: 0 },
      uFocus: { value: 0 },
      uPick: { value: 0 },
      uSlice: { value: 0 },
      uKill: { value: 0 },
    };
    const flowMat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
    });
    const flow = new THREE.Line(flowGeo, flowMat);
    flow.frustumCulled = false;
    flow.renderOrder = 1; // strands write no depth: drawn any earlier, the plate and the gate are painted over them
    scene.add(flow);

    let width = 1;
    let height = 1;
    let pull = 1; // portrait screens stand further back
    const resize = () => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (!w || !h) return; // a collapsed window would turn the projection into NaN
      width = w;
      height = h;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.fov = camera.aspect < 1 ? 58 : 40;
      pull = camera.aspect < 1 ? 1.5 : 1;
      camera.updateProjectionMatrix();
    };
    resize();
    window.addEventListener('resize', resize);

    const look = new THREE.Vector3();
    const v = new THREE.Vector3();
    stage.project = (x, y, z) => {
      v.set(x, y, z).project(camera);
      return [(v.x * 0.5 + 0.5) * width, (-v.y * 0.5 + 0.5) * height];
    };

    // Only draw while the story is on screen
    let visible = true;
    const story = document.querySelector('[data-story]');
    const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
    if (story) io.observe(story);

    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // The camera leans a little towards the pointer
    const lean = { x: 0, y: 0, tx: 0, ty: 0 };
    const onPointer = (e: PointerEvent) => {
      lean.tx = e.clientX / window.innerWidth - 0.5;
      lean.ty = e.clientY / window.innerHeight - 0.5;
    };
    if (!still) window.addEventListener('pointermove', onPointer);

    let last = performance.now();
    let flowTime = 0;
    let raf = 0;

    const frame = (now: number) => {
      if (!still) raf = requestAnimationFrame(frame); // reduced motion: a still scene, drawn on load and on resize
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      if (!visible && !still) return;
      if (!still) flowTime += dt * (1 + (stage.warp + stage.rush) * 6);
      uniforms.uTime.value = flowTime;
      uniforms.uLight.value = stage.light;
      uniforms.uWarp.value = stage.warp;
      uniforms.uFocus.value = stage.focus;
      uniforms.uPick.value = stage.pick;
      uniforms.uSlice.value = stage.slice;
      uniforms.uKill.value = stage.kill;

      bg.copy(DARK).lerp(LIGHT, stage.light);
      fog.color.copy(bg);
      gridMat.color.copy(GRID_DARK).lerp(GRID_LIGHT, stage.light);
      trackMat.color.copy(TRACK_DARK).lerp(TRACK_LIGHT, stage.light);
      gaugeMat.color.copy(LIGHT).lerp(DARK, stage.light); // ink on the scene's ground
      nodeMats.forEach((m) => m.color.copy(NODE_DARK).lerp(NODE_LIGHT, stage.light));
      nodeMats[2].color.lerp(CYAN, Math.max(stage.pick, stage.slice) * (1 - stage.kill));

      // Everything on the floor belongs to the spire: it fades out while the strands are a tunnel
      const spire = 1 - stage.warp;
      gaugeMat.opacity = nodeMats[1].opacity = nodeMats[2].opacity = spire;
      nodeMats[0].opacity = spire * (1 - 0.9 * stage.focus);
      nodeMats[3].opacity = spire * stage.focus;
      trackMat.opacity = spire * Math.min(1, stage.gauge * 3);
      nodes.forEach((n) => (n.visible = spire > 0.01));
      plate.visible = nodeMats[3].opacity > 0.01;
      track.visible = gauge.visible = spire > 0.01 && stage.gauge > 0;
      gauge.geometry.setDrawRange(0, Math.round(stage.gauge * GAUGE_STEPS) * 6);

      // Make room for the callouts: the subject moves left on wide screens, down on tall ones
      const tall = camera.aspect < 1;
      camera.setViewOffset(
        width,
        height,
        tall ? 0 : -stage.shift * width,
        tall ? stage.shift * 0.5 * height : 0,
        width,
        height,
      );

      lean.x += (lean.tx - lean.x) * 0.04;
      lean.y += (lean.ty - lean.y) * 0.04;
      look.set(stage.lookX, stage.lookY, stage.lookZ);
      // The intro starts further out and settles in as its rush fades
      camera.position
        .set(stage.camX, stage.camY, stage.camZ)
        .sub(look)
        .multiplyScalar(pull * (1 + stage.rush * 0.2))
        .add(look);
      camera.lookAt(look);
      camera.translateX(lean.x * 1.2);
      camera.translateY(-lean.y * 0.8);
      camera.lookAt(look);
      renderer.render(scene, camera);
    };
    frame(last);
    const redraw = () => still && frame(performance.now()); // after resize(): setSize clears the canvas
    window.addEventListener('resize', redraw);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      window.removeEventListener('resize', redraw);
      window.removeEventListener('pointermove', onPointer);
      io.disconnect();
      stage.project = null;
      document.documentElement.classList.remove('gl');
      [grid.geometry, track.geometry, gauge.geometry, plate.geometry, nodeGeo, flowGeo, gridMat, trackMat, gaugeMat, flowMat, renderer, ...nodeMats].forEach(
        (o) => o.dispose(),
      );
    };
  }, []);

  return <canvas ref={ref} className="scene-canvas" aria-hidden="true" />;
}
