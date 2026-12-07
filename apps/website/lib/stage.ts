// Shared mutable state. GSAP (components/Motion.tsx) writes it on scroll,
// the WebGL loop (components/Scene.tsx) reads it every frame.
export const stage = {
  camX: 5,
  camY: 8,
  camZ: 22,
  lookX: -1.6,
  lookY: -0.4,
  lookZ: 0,
  light: 0, // 0 = obsidian scene, 1 = titanium scene
  warp: 0, // 1 = the strands open into a tunnel the camera flies through
  rush: 0, // extra flow speed, driven by the intro
  shift: 0, // room made for the callouts: the subject moves left on wide screens, down on tall ones

  // What the scene is explaining, 0..1 each. The callouts switch these on (data-set in app/page.tsx).
  focus: 0, // only book A and book B stay lit
  pick: 0, // book B is the cheaper one: it lights up and the order runs out to it
  slice: 0, // the order leaves in matched slices on both books
  kill: 0, // every flow stops
  gauge: 0, // how far round the risk gate is filled

  // World point -> viewport pixels. Set by the scene once WebGL is up.
  project: null as null | ((x: number, y: number, z: number) => [number, number]),
};
