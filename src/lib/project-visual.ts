/** Stable colors make image-free projects recognizable without external image requests. */
export function projectHue(identity: string): number {
  return [...identity].reduce((hue, character) => (hue * 31 + character.charCodeAt(0)) % 360, 0);
}
