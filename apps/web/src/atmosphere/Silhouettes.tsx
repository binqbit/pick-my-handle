/**
 * Graveyard skyline for the bottom of the atmosphere: a distant hill with a
 * crooked house, dead trees and a leaning fence, then tombstones in the
 * foreground. Three depth layers so pointer/scroll parallax reads as depth.
 * Purely decorative (the parent is `aria-hidden`).
 */
import { memo } from 'react';

const VIEWBOX = '0 0 1440 320';

/** Rounded-top headstone with its base at (x, base), optionally tilted. */
function stone(x: number, base: number, w: number, h: number) {
  const r = w / 2;
  return `M${x} ${base}V${base - h + r}A${r} ${r} 0 0 1 ${x + w} ${base - h + r}V${base}Z`;
}

const FENCE_POSTS = Array.from({ length: 15 }, (_, i) => {
  const x = 470 + i * 24;
  // Deterministic "crookedness": each post leans and sinks a little differently.
  const lean = ((i * 37) % 11) - 5;
  const sink = (i * 13) % 7;
  const h = 46 - sink - (i === 6 || i === 7 ? 14 : 0);
  return { x, lean, h, missing: i === 10 };
});

function FarLayer() {
  return (
    <svg
      className="atmo__sil atmo__sil--far"
      viewBox={VIEWBOX}
      preserveAspectRatio="xMidYMax slice"
      focusable="false"
    >
      <path d="M0 236C170 206 320 186 470 198S760 244 905 222S1170 168 1440 206V320H0Z" />
      {/* Crooked house on the hill, one tower, a lit window. */}
      <path d="M1046 196L1049 146L1042 147L1076 112L1080 96L1087 96L1088 106L1112 136L1105 138L1108 192Z" />
      <path d="M1100 160L1101 104L1096 104L1110 74L1123 103L1118 104L1120 182Z" />
      <path d="M1083 196L1084 156L1092 156L1093 196Z" className="atmo__sil-cut" />
      <rect x="1061" y="154" width="9" height="11" rx="1" className="atmo__window" />
      <rect
        x="1106"
        y="116"
        width="6"
        height="9"
        rx="1"
        className="atmo__window atmo__window--dim"
      />
      {/* Far trees. */}
      <path d="M262 196L265 160L252 146L266 152L268 132L272 150L284 138L274 160L276 194Z" />
      <path d="M1280 186L1283 150L1271 136L1284 142L1286 122L1290 140L1301 128L1292 150L1294 184Z" />
      <path d="M1340 196L1342 168L1333 158L1343 162L1345 148L1348 162L1356 154L1350 168L1352 194Z" />
    </svg>
  );
}

function MidLayer() {
  return (
    <svg
      className="atmo__sil atmo__sil--mid"
      viewBox={VIEWBOX}
      preserveAspectRatio="xMidYMax slice"
      focusable="false"
    >
      <path d="M0 282C200 266 400 278 600 274S1000 264 1200 278S1380 270 1440 274V320H0Z" />
      <g className="atmo__tree" fill="none" strokeLinecap="round" strokeLinejoin="round">
        {/* Left dead tree. */}
        <path strokeWidth="10" d="M128 290C124 250 132 226 124 196C118 170 126 152 121 128" />
        <path
          strokeWidth="5"
          d="M125 210C102 196 86 178 62 168M126 186C148 170 158 154 178 136M121 146C104 130 100 116 88 102M122 140C130 122 138 112 134 94"
        />
        <path
          strokeWidth="2.5"
          d="M62 168L44 160M74 174L66 190M178 136L192 122M160 152L170 140M88 102L76 96M134 94L142 80M100 122L90 118"
        />
        {/* Right dead tree. */}
        <path
          strokeWidth="11"
          d="M1318 288C1322 246 1312 220 1320 188C1326 160 1316 140 1322 112"
        />
        <path
          strokeWidth="5"
          d="M1318 200C1342 186 1360 168 1386 160M1316 176C1294 160 1284 144 1262 128M1322 132C1338 116 1342 104 1356 92M1321 126C1312 110 1306 98 1310 80"
        />
        <path
          strokeWidth="2.5"
          d="M1386 160L1404 154M1372 166L1380 182M1262 128L1248 116M1282 142L1272 130M1356 92L1368 86M1310 80L1302 66"
        />
      </g>
      {/* Leaning fence. */}
      <g className="atmo__fence">
        <path d="M466 254C560 248 660 252 822 246L822 251C660 257 560 253 466 259Z" />
        <path d="M466 272C580 268 680 272 822 266L822 271C680 277 580 273 466 277Z" />
        {FENCE_POSTS.filter((p) => !p.missing).map((p) => (
          <path
            key={p.x}
            transform={`rotate(${p.lean} ${p.x + 3} 282)`}
            d={`M${p.x} 284V${284 - p.h + 8}L${p.x + 3} ${284 - p.h}L${p.x + 6} ${284 - p.h + 8}V284Z`}
          />
        ))}
      </g>
    </svg>
  );
}

function NearLayer() {
  return (
    <svg
      className="atmo__sil atmo__sil--near"
      viewBox={VIEWBOX}
      preserveAspectRatio="xMidYMax slice"
      focusable="false"
    >
      <path d="M0 300C240 288 480 296 720 292S1200 284 1440 296V320H0Z" />
      <path transform="rotate(-6 268 298)" d={stone(250, 300, 36, 52)} />
      <path transform="rotate(4 330 296)" d={stone(318, 298, 24, 34)} />
      <path transform="rotate(3 940 292)" d={stone(920, 294, 40, 58)} />
      <path transform="rotate(-8 1012 292)" d={stone(1000, 294, 22, 30)} />
      <path transform="rotate(-4 1180 290)" d={stone(1164, 292, 30, 44)} />
      {/* Leaning cross. */}
      <path
        transform="rotate(7 640 292)"
        d="M636 294V244H624V236H636V222H644V236H656V244H644V294Z"
      />
      {/* Jack-o'-lantern by the big headstone, eyes faintly lit. */}
      <path d="M868 296C850 296 846 282 852 274C856 268 864 266 872 268C874 262 878 260 880 258L884 260C882 263 881 266 881 268C889 266 897 268 900 274C906 282 902 296 884 296Z" />
      <g className="atmo__lantern">
        <path d="M862 280L868 276L870 282Z" />
        <path d="M884 282L886 276L892 280Z" />
        <path d="M864 288C870 291 882 291 890 288L886 286L882 289L877 286L872 289L868 286Z" />
      </g>
    </svg>
  );
}

export type SilhouetteDepth = 'far' | 'mid' | 'near';

const LAYERS: Record<SilhouetteDepth, () => JSX.Element> = {
  far: FarLayer,
  mid: MidLayer,
  near: NearLayer,
};

/**
 * One silhouette depth layer, fixed to the bottom. Layers are separate so fog
 * and the canvas can sit between them. Static markup, so it never re-renders.
 */
export const Silhouette = memo(function Silhouette({ depth }: { depth: SilhouetteDepth }) {
  const Layer = LAYERS[depth];
  return (
    <div className={`atmo__depth atmo__depth--${depth}`}>
      <Layer />
    </div>
  );
});
