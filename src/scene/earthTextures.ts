import * as THREE from 'three';

/**
 * Generates a crisp radial glow sprite used for subtle orbital, seismic,
 * and weather telemetry beacons overlaid on the real NASA Earth imagery.
 */
export function createGlowSpriteTexture(): THREE.CanvasTexture {
  const glowCanvas = document.createElement('canvas');
  glowCanvas.width = 64;
  glowCanvas.height = 64;
  const ctx = glowCanvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.24, 'rgba(255,255,255,0.75)');
  grad.addColorStop(0.58, 'rgba(255,255,255,0.2)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);

  const tex = new THREE.CanvasTexture(glowCanvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
