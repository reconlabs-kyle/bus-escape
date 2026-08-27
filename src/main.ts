// Boot entry point. Wires the real (three.js-backed) RendererPort into the
// game orchestrator. Per the W1-T1 contract (src/game/renderer-port.ts),
// this file always injects bridge: 'animated' — the other BridgeMode values
// ('fastForward', 'immediate') exist only for headless tests and gates.
//
// createApp() itself (src/game/app.ts) and the concrete renderer
// (src/render/scene.ts) land in later waves; this stub only proves the
// scaffolding boots and mounts the DOM shell from index.html.

const canvas = document.querySelector<HTMLCanvasElement>('#scene-canvas');
const uiRoot = document.querySelector<HTMLDivElement>('#ui-root');

if (!canvas || !uiRoot) {
  throw new Error('bus-escape: expected #scene-canvas and #ui-root in index.html');
}

// Deferred to M3-T5 (game orchestrator) + M2 (renderer): once those land,
// this becomes
//   createApp({ renderer: createThreeRenderer(canvas), bridge: 'animated', levels })
console.info('[bus-escape] scaffolding booted; game orchestrator not wired yet.');
