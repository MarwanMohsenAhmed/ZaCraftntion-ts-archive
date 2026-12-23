// packages/ui/src/mc/mcIcons.ts
// Original procedural SVG pixel-art icons for blocks, items, and HUD glyphs.
// Zero Mojang textures or downloaded assets.

const BLOCK_COLORS: Readonly<Record<string, { top: string; left: string; right: string; accent?: string }>> = {
  grass_block: { top: "#6ab845", left: "#79553a", right: "#5c3f2a", accent: "#5ea83c" },
  dirt: { top: "#866043", left: "#725036", right: "#593e29" },
  stone: { top: "#8a8a8a", left: "#727272", right: "#595959" },
  cobblestone: { top: "#7f7f7f", left: "#666666", right: "#4f4f4f", accent: "#9e9e9e" },
  oak_planks: { top: "#b58b52", left: "#9c7442", right: "#7e5c33", accent: "#c79e65" },
  oak_log: { top: "#b38a57", left: "#6c4f31", right: "#523b24", accent: "#8c6943" },
  oak_leaves: { top: "#4f9b32", left: "#3d7f25", right: "#2d611a", accent: "#62b542" },
  sand: { top: "#e2d49a", left: "#cfc082", right: "#b8a76b" },
  gravel: { top: "#87827d", left: "#706b66", right: "#5a5652", accent: "#9f9994" },
  glass: { top: "#c7e9f5", left: "#a8d8eb", right: "#8cc6dc", accent: "#ffffff" },
  water: { top: "#3b76d9", left: "#2d62ba", right: "#224d94" },
  lava: { top: "#ff7a1a", left: "#e0550a", right: "#b33b00", accent: "#ffcf40" },
  brick: { top: "#a64c3d", left: "#8f3f32", right: "#753227", accent: "#c7c0ba" },
  tnt: { top: "#c9382b", left: "#e8e8e8", right: "#a62b20", accent: "#242424" },
  crafting_table: { top: "#b88a50", left: "#8a5a32", right: "#6e4625", accent: "#3b3b3b" },
  furnace: { top: "#7d7d7d", left: "#666666", right: "#4f4f4f", accent: "#ff8c24" },
  chest: { top: "#a8773c", left: "#8f6330", right: "#704d24", accent: "#d9d9d9" },
  iron_ore: { top: "#878787", left: "#727272", right: "#5a5a5a", accent: "#d8b498" },
  coal_ore: { top: "#858585", left: "#707070", right: "#575757", accent: "#262626" },
  gold_ore: { top: "#878787", left: "#727272", right: "#5a5a5a", accent: "#f5d042" },
  diamond_ore: { top: "#878787", left: "#727272", right: "#5a5a5a", accent: "#54e6eb" },
  obsidian: { top: "#291d3b", left: "#1c1329", right: "#110a1a", accent: "#4b2c70" },
  bedrock: { top: "#5c5c5c", left: "#424242", right: "#292929", accent: "#787878" },
  torch: { top: "#ffe46b", left: "#8a5f32", right: "#6b4824", accent: "#ff9900" },
};

function hashHue(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 360;
}

export function formatBlockDisplayName(rawKey: string): string {
  const clean = rawKey.replace(/^minecraft:/, "").replace(/\[.*$/, "");
  if (!clean || clean === "air") return "Empty";
  return clean
    .split("_")
    .map((p) => (p ? p[0]!.toUpperCase() + p.slice(1) : ""))
    .join(" ");
}

/** Returns an original isometric pixel-block SVG data URI for any block/item key. */
const ITEM_ICON_COLORS: Readonly<Record<string, { main: string; accent: string }>> = {
  stick: { main: "#9c7244", accent: "#6e4d2c" },
  coal: { main: "#29292b", accent: "#4d4d52" },
  iron_ingot: { main: "#d8dee6", accent: "#9aa5b1" },
  gold_ingot: { main: "#f5d042", accent: "#c99b18" },
  diamond: { main: "#54e6eb", accent: "#c4fbff" },
  apple: { main: "#d93025", accent: "#5aa832" },
  wooden_pickaxe: { main: "#a87e4a", accent: "#6e4f2d" },
  stone_pickaxe: { main: "#8a8a8a", accent: "#6e4f2d" },
  iron_pickaxe: { main: "#d0d7df", accent: "#6e4f2d" },
  diamond_pickaxe: { main: "#54e6eb", accent: "#6e4f2d" },
  wooden_sword: { main: "#a87e4a", accent: "#6e4f2d" },
  stone_sword: { main: "#8a8a8a", accent: "#6e4f2d" },
  iron_sword: { main: "#d0d7df", accent: "#6e4f2d" },
  leather_helmet: { main: "#995c33", accent: "#663a1d" },
  leather_chestplate: { main: "#995c33", accent: "#663a1d" },
  leather_leggings: { main: "#995c33", accent: "#663a1d" },
  leather_boots: { main: "#995c33", accent: "#663a1d" },
  iron_helmet: { main: "#ced6de", accent: "#8c96a1" },
  iron_chestplate: { main: "#ced6de", accent: "#8c96a1" },
  iron_leggings: { main: "#ced6de", accent: "#8c96a1" },
  iron_boots: { main: "#ced6de", accent: "#8c96a1" },
};

export function getBlockIconDataUri(rawKey: string): string {
  const clean = rawKey.replace(/^minecraft:/, "").replace(/\[.*$/, "");
  if (!clean || clean === "air") {
    return "data:image/svg+xml;utf8," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"></svg>`);
  }
  const itemCol = ITEM_ICON_COLORS[clean];
  if (itemCol) {
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" shape-rendering="crispEdges">` +
      `<rect x="3" y="3" width="10" height="10" fill="${itemCol.main}" stroke="#1b1b1b" stroke-width="1"/>` +
      `<rect x="5" y="5" width="4" height="4" fill="${itemCol.accent}"/>` +
      `</svg>`;
    return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  }
  let colors = BLOCK_COLORS[clean];
  if (!colors) {
    const hue = hashHue(clean);
    colors = {
      top: `hsl(${hue}, 42%, 58%)`,
      left: `hsl(${hue}, 38%, 45%)`,
      right: `hsl(${hue}, 36%, 34%)`,
    };
  }
  const accentRect = colors.accent
    ? `<rect x="4" y="8" width="2" height="2" fill="${colors.accent}"/><rect x="10" y="9" width="2" height="2" fill="${colors.accent}"/>`
    : "";
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" shape-rendering="crispEdges">` +
    `<polygon points="8,1 15,4.5 8,8 1,4.5" fill="${colors.top}"/>` +
    `<polygon points="1,4.5 8,8 8,15 1,11.5" fill="${colors.left}"/>` +
    `<polygon points="15,4.5 8,8 8,15 15,11.5" fill="${colors.right}"/>` +
    accentRect +
    `<path d="M8,1 L15,4.5 L15,11.5 L8,15 L1,11.5 L1,4.5 Z" fill="none" stroke="#1b1b1b" stroke-width="0.6"/>` +
    `</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/** Original procedural pixel-art HUD icons (heart, hunger, armor, air). */
export function getHudIconSvg(kind: "heartFull" | "heartHalf" | "heartEmpty" | "hungerFull" | "hungerEmpty" | "armorFull" | "armorEmpty" | "air"): string {
  switch (kind) {
    case "heartFull":
      return `<svg viewBox="0 0 9 9" width="14" height="14" shape-rendering="crispEdges"><path d="M1 1h2v1h1v1h1V2h1V1h2v1h1v3H8v1H7v1H6v1H5v1H4V8H3V7H2V6H1V5H0V2h1V1z" fill="#000"/><path d="M1 2h2v1h1v1h1V3h1V2h2v3H7v1H6v1H5v1H4V7H3V6H2V5H1V2z" fill="#ff2a2a"/><rect x="2" y="2" width="1" height="1" fill="#ff9e9e"/></svg>`;
    case "heartHalf":
      return `<svg viewBox="0 0 9 9" width="14" height="14" shape-rendering="crispEdges"><path d="M1 1h2v1h1v1h1V2h1V1h2v1h1v3H8v1H7v1H6v1H5v1H4V8H3V7H2V6H1V5H0V2h1V1z" fill="#000"/><path d="M1 2h2v1h1v1h1v4H4V7H3V6H2V5H1V2z" fill="#ff2a2a"/><path d="M5 3h1V2h2v3H7v1H6v1H5V3z" fill="#3a2a2a"/><rect x="2" y="2" width="1" height="1" fill="#ff9e9e"/></svg>`;
    case "heartEmpty":
      return `<svg viewBox="0 0 9 9" width="14" height="14" shape-rendering="crispEdges"><path d="M1 1h2v1h1v1h1V2h1V1h2v1h1v3H8v1H7v1H6v1H5v1H4V8H3V7H2V6H1V5H0V2h1V1z" fill="#000"/><path d="M1 2h2v1h1v1h1V3h1V2h2v3H7v1H6v1H5v1H4V7H3V6H2V5H1V2z" fill="#3a2a2a"/></svg>`;
    case "hungerFull":
      return `<svg viewBox="0 0 9 9" width="14" height="14" shape-rendering="crispEdges"><rect x="1" y="1" width="5" height="5" fill="#000"/><rect x="5" y="5" width="3" height="3" fill="#000"/><rect x="2" y="2" width="3" height="3" fill="#c9722d"/><rect x="2" y="2" width="1" height="1" fill="#f0a660"/><rect x="6" y="6" width="1" height="1" fill="#e6e6e6"/></svg>`;
    case "hungerEmpty":
      return `<svg viewBox="0 0 9 9" width="14" height="14" shape-rendering="crispEdges"><rect x="1" y="1" width="5" height="5" fill="#000"/><rect x="5" y="5" width="3" height="3" fill="#000"/><rect x="2" y="2" width="3" height="3" fill="#3a2d24"/></svg>`;
    case "armorFull":
      return `<svg viewBox="0 0 9 9" width="14" height="14" shape-rendering="crispEdges"><path d="M1 1h7v5H7v1H6v1H5v1H4V8H3V7H2V6H1V1z" fill="#000"/><path d="M2 2h5v4H6v1H5v1H4V7H3V6H2V2z" fill="#b8c4d0"/><rect x="2" y="2" width="2" height="2" fill="#e6eef7"/></svg>`;
    case "armorEmpty":
      return `<svg viewBox="0 0 9 9" width="14" height="14" shape-rendering="crispEdges"><path d="M1 1h7v5H7v1H6v1H5v1H4V8H3V7H2V6H1V1z" fill="#000"/><path d="M2 2h5v4H6v1H5v1H4V7H3V6H2V2z" fill="#3b3e42"/></svg>`;
    case "air":
      return `<svg viewBox="0 0 9 9" width="13" height="13" shape-rendering="crispEdges"><rect x="2" y="1" width="5" height="7" fill="#000"/><rect x="1" y="2" width="7" height="5" fill="#000"/><rect x="2" y="2" width="5" height="5" fill="#46a8ff"/><rect x="3" y="3" width="2" height="1" fill="#ccebff"/></svg>`;
  }
}

/** Original procedural SVG voxel character preview for Inventory screen (zero Mojang skin). */
export function getPlayerPreviewSvg(armorPoints = 0): string {
  const chestColor = armorPoints >= 10 ? "#c8d0d8" : armorPoints > 0 ? "#8f5b38" : "#2f9aa8";
  const legColor = armorPoints >= 10 ? "#9aa5b1" : armorPoints > 0 ? "#6e4429" : "#3a4d8f";
  const headHat = armorPoints >= 10
    ? `<rect x="14" y="4" width="16" height="5" fill="#d4dde6" stroke="#000" stroke-width="1"/>`
    : armorPoints > 0
      ? `<rect x="14" y="4" width="16" height="5" fill="#9c643c" stroke="#000" stroke-width="1"/>`
      : "";
  return `<svg viewBox="0 0 44 64" width="60" height="88" shape-rendering="crispEdges">
    <rect x="14" y="6" width="16" height="15" fill="#d9a57c" stroke="#000" stroke-width="1"/>
    ${headHat}
    <rect x="17" y="12" width="3" height="2" fill="#222"/>
    <rect x="24" y="12" width="3" height="2" fill="#222"/>
    <rect x="12" y="21" width="20" height="20" fill="${chestColor}" stroke="#000" stroke-width="1"/>
    <rect x="6" y="21" width="6" height="18" fill="${chestColor}" stroke="#000" stroke-width="1"/>
    <rect x="32" y="21" width="6" height="18" fill="${chestColor}" stroke="#000" stroke-width="1"/>
    <rect x="13" y="41" width="9" height="18" fill="${legColor}" stroke="#000" stroke-width="1"/>
    <rect x="22" y="41" width="9" height="18" fill="${legColor}" stroke="#000" stroke-width="1"/>
  </svg>`;
}
