// Single import surface for three.js "examples/jsm" addon modules (plan §5
// R4: addon APIs churn more across three versions than the core library —
// funnel every addon import through this one file so a `three` version bump
// only ever requires touching one place).

export { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
export { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
