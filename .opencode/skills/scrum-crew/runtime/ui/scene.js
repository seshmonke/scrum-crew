const W = 960;
const H = 600;

const C = {
  outline: "#4a3b2f",
  ink: "#2f2a24",
  wall: "#e8d7b9",
  wallDark: "#d8c3a0",
  floor: "#f7e8cb",
  floorPlank: "#eedcbb",
  floorSeam: "#e6d2ad",
  wood: "#b9855c",
  woodLight: "#dcaf7c",
  woodDark: "#8f6242",
  cream: "#fff6e2",
  paper: "#fffaf0",
  sage: "#7ba686",
  sageDark: "#4e7a5e",
  sageLight: "#cfe3c0",
  sagePale: "#e5eed9",
  terra: "#e2725b",
  terraDark: "#a94e3a",
  terraLight: "#f3b3a2",
  butter: "#f2c14e",
  butterLight: "#fae7b0",
  butterDark: "#9a7420",
  blue: "#6d8fb3",
  blueDark: "#456485",
  blueLight: "#b7cbe0",
  bluePale: "#e7eef5",
  rose: "#d98b9a",
  roseLight: "#eab0b8",
  rosePale: "#f2d7d9",
  metal: "#cbbfa8",
  metalDark: "#a79b86",
};

const STATIONS = {
  board: { x: 160, y: 140 },
  worker: { x: 180, y: 310 },
  checks: { x: 470, y: 140 },
  reviewer: { x: 770, y: 310 },
  security: { x: 790, y: 512 },
  merge: { x: 792, y: 140 },
  human: { x: 170, y: 512 },
  hub: { x: 470, y: 310 },
};

const MARKERS = {
  prepare: { x: 470, y: 352 },
  worker: { x: 270, y: 364 },
  checks: { x: 480, y: 154 },
  review: { x: 676, y: 364 },
  security: { x: 742, y: 526 },
  merge: { x: 842, y: 138 },
  human: { x: 212, y: 500 },
  done: { x: 842, y: 138 },
};

const FLOW_STATION = {
  prepare: "hub",
  worker: "worker",
  checks: "checks",
  review: "reviewer",
  security: "security",
  merge: "merge",
  human: "human",
};

const HIT_BOXES = [
  { role: "human", x: 86, y: 472, w: 200, h: 96 },
  { role: "security", x: 738, y: 462, w: 104, h: 96 },
  { role: "runtime", x: 416, y: 264, w: 108, h: 84 },
  { role: "worker", x: 138, y: 258, w: 86, h: 88 },
  { role: "reviewer", x: 728, y: 258, w: 86, h: 88 },
];

const PEOPLE = {
  worker: {
    skin: "#f2c9a5",
    skinShade: "#dfae88",
    hair: "#7a4b2e",
    hairStyle: "bun",
    top: C.sage,
    topDark: C.sageDark,
    apron: "#fff2d8",
    accent: C.sageDark,
  },
  reviewer: {
    skin: "#e8b48f",
    skinShade: "#cf9772",
    hair: "#3f3244",
    hairStyle: "pony",
    top: C.blue,
    topDark: C.blueDark,
    apron: null,
    glasses: C.ink,
    accent: C.blue,
  },
  security: {
    skin: "#c98f6b",
    skinShade: "#aa7352",
    hair: "#2f2a24",
    hairStyle: "cap",
    cap: "#4f6f92",
    top: "#c9962e",
    topDark: "#9a7420",
    apron: null,
    accent: C.butter,
  },
};

const Z_MAP = ["11111", "00010", "00100", "01000", "11111"];
const CONFETTI_COLORS = [C.terra, C.butter, C.sage, C.blue, C.rose, C.cream];

function px(ctx, x, y, w, h, color) {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

function pixelRound(ctx, x, y, w, h, cut, color) {
  const c = Math.min(cut, Math.floor(w / 2), Math.floor(h / 2));
  const half = Math.floor(c / 2);
  px(ctx, x + c, y, w - 2 * c, h, color);
  px(ctx, x, y + c, w, h - 2 * c, color);
  if (half > 0) px(ctx, x + half, y + half, w - 2 * half, h - 2 * half, color);
}

function outlineRound(ctx, x, y, w, h, cut, fill, border = 3, outline = C.outline) {
  pixelRound(ctx, x - border, y - border, w + border * 2, h + border * 2, cut + border, outline);
  pixelRound(ctx, x, y, w, h, cut, fill);
}

function outlineRect(ctx, x, y, w, h, fill, border = 3, outline = C.outline) {
  px(ctx, x - border, y - border, w + border * 2, h + border * 2, outline);
  px(ctx, x, y, w, h, fill);
}

function drawPlant(ctx, x, y) {
  // leaves first, pot in front
  px(ctx, x + 10, y + 16, 6, 18, C.sageDark);
  px(ctx, x + 2, y + 8, 12, 14, C.sageDark);
  px(ctx, x + 6, y + 2, 12, 16, C.sage);
  px(ctx, x + 20, y + 8, 12, 18, C.sage);
  px(ctx, x + 16, y + 18, 10, 12, "#8fb596");
  px(ctx, x + 8, y + 6, 4, 4, "#a9c7a3");
  px(ctx, x + 24, y + 12, 4, 4, "#a9c7a3");
  px(ctx, x - 2, y + 30, 38, 7, C.outline);
  px(ctx, x, y + 32, 34, 7, C.terra);
  px(ctx, x + 3, y + 39, 28, 22, C.outline);
  px(ctx, x + 5, y + 39, 24, 22, "#cf6b55");
  px(ctx, x + 5, y + 48, 24, 3, C.terraDark);
}

function drawRoom(ctx) {
  px(ctx, 0, 0, W, H, C.wall);
  // soft wall corners
  px(ctx, 0, 0, W, 12, C.wallDark);
  px(ctx, 0, 0, 12, H, C.wallDark);
  px(ctx, W - 12, 0, 12, H, C.wallDark);
  px(ctx, 0, H - 12, W, 12, C.wallDark);

  pixelRound(ctx, 18, 18, W - 36, H - 36, 18, C.outline);
  pixelRound(ctx, 21, 21, W - 42, H - 42, 15, "#d9c5a2");
  pixelRound(ctx, 27, 27, W - 54, H - 54, 12, C.floor);

  ctx.save();
  ctx.beginPath();
  ctx.rect(27, 27, W - 54, H - 54);
  ctx.clip();
  for (let y = 75; y < H - 27; y += 48) {
    px(ctx, 27, y, W - 54, 2, C.floorPlank);
  }
  for (let row = 0; row < 12; row += 1) {
    const y = 27 + row * 48;
    const offset = row % 2 === 0 ? 74 : 142;
    for (let x = offset; x < W - 27; x += 136) {
      px(ctx, x, y + 2, 2, 46, C.floorPlank);
    }
  }
  // sun patch from an imaginary window
  px(ctx, 640, 28, 210, 12, "rgba(255, 248, 225, 0.28)");
  ctx.restore();
}

function dashedPath(ctx, points) {
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i].x, points[i].y);
  ctx.stroke();
}

function drawLanes(ctx) {
  ctx.save();
  ctx.strokeStyle = "rgba(122, 104, 82, 0.25)";
  ctx.lineWidth = 3;
  ctx.setLineDash([4, 10]);
  dashedPath(ctx, [{ x: 160, y: 192 }, { x: 178, y: 260 }]);
  dashedPath(ctx, [{ x: 254, y: 286 }, { x: 394, y: 196 }]);
  dashedPath(ctx, [{ x: 546, y: 196 }, { x: 696, y: 286 }]);
  dashedPath(ctx, [{ x: 802, y: 270 }, { x: 802, y: 204 }]);
  dashedPath(ctx, [{ x: 852, y: 350 }, { x: 888, y: 350 }, { x: 888, y: 476 }, { x: 846, y: 498 }]);
  dashedPath(ctx, [{ x: 322, y: 470 }, { x: 438, y: 456 }, { x: 470, y: 404 }]);
  ctx.restore();
}

function drawRug(ctx) {
  // woven sage rug with fringe, stripes and a small pixel motif
  pixelRound(ctx, 320, 236, 300, 184, 18, "#c3d5b6");
  pixelRound(ctx, 330, 246, 280, 164, 14, "#e5eedb");
  for (const x of [316, 622]) {
    for (let y = 262; y <= 394; y += 18) {
      px(ctx, x, y, 6, 10, "#c3d5b6");
    }
  }
  for (const y of [272, 308, 346, 382]) {
    px(ctx, 344, y, 252, 3, "#d3e2c4");
  }
  px(ctx, 344, 262, 252, 4, "#b9cea9");
  px(ctx, 344, 392, 252, 4, "#b9cea9");
  for (const [x, y] of [[360, 296], [594, 296], [360, 360], [594, 360]]) {
    px(ctx, x - 3, y, 12, 6, "#c3d5b6");
    px(ctx, x, y - 3, 6, 12, "#c3d5b6");
  }
}

function drawTopStations(ctx) {
  // Task board
  outlineRect(ctx, 76, 84, 170, 100, C.wood, 3);
  px(ctx, 82, 90, 158, 88, "#d8ab7c");
  px(ctx, 82, 90, 158, 7, "#c5976a");
  px(ctx, 86, 176, 150, 5, C.woodDark);

  outlineRect(ctx, 96, 104, 34, 44, C.cream, 2);
  px(ctx, 111, 99, 6, 6, C.terra);
  px(ctx, 102, 116, 22, 3, "#c8b79b");
  px(ctx, 102, 124, 16, 3, "#d8c8ad");
  px(ctx, 102, 132, 20, 3, "#d8c8ad");

  outlineRect(ctx, 142, 112, 38, 36, C.butterLight, 2);
  px(ctx, 158, 107, 6, 6, C.blue);
  px(ctx, 148, 123, 24, 3, "#c9ae70");
  px(ctx, 148, 131, 18, 3, "#d9c086");

  outlineRect(ctx, 192, 102, 34, 46, C.sageLight, 2);
  px(ctx, 207, 97, 6, 6, C.butterDark);
  px(ctx, 198, 114, 22, 3, "#9db797");
  px(ctx, 198, 122, 16, 3, "#b4c9ae");
  px(ctx, 198, 130, 20, 3, "#b4c9ae");

  // Checks machine
  outlineRect(ctx, 384, 84, 172, 100, C.metal, 3);
  px(ctx, 390, 90, 160, 88, "#d8cebb");
  px(ctx, 390, 90, 160, 9, "#bfb39c");
  px(ctx, 390, 172, 160, 6, "#b3a791");

  outlineRect(ctx, 406, 108, 66, 34, "#39453f", 2);
  px(ctx, 412, 114, 54, 22, "#40534a");
  px(ctx, 416, 118, 20, 3, "#7fa18a");
  px(ctx, 416, 124, 32, 3, "#8d7f66");
  px(ctx, 416, 130, 14, 3, "#8d7f66");

  for (const x of [490, 512, 534]) {
    px(ctx, x, 104, 16, 16, C.outline);
    px(ctx, x + 3, 107, 10, 10, "#8f8878");
  }
  px(ctx, 490, 130, 16, 10, "#b5a993");
  px(ctx, 512, 130, 16, 10, "#b5a993");
  px(ctx, 534, 130, 16, 10, "#b5a993");
  px(ctx, 492, 132, 12, 3, "#c9bda7");
  px(ctx, 514, 132, 12, 3, "#c9bda7");
  px(ctx, 536, 132, 12, 3, "#c9bda7");

  outlineRect(ctx, 422, 148, 112, 20, "#b8ab94", 2);
  px(ctx, 428, 153, 100, 5, "#eee3ce");
  px(ctx, 428, 161, 100, 3, "#8f8673");
  px(ctx, 396, 184, 18, 6, C.outline);
  px(ctx, 526, 184, 18, 6, C.outline);

  // Delivery station
  outlineRect(ctx, 704, 84, 176, 100, C.wood, 3);
  px(ctx, 710, 90, 164, 88, "#f1e1c2");
  px(ctx, 710, 90, 164, 8, "#dbc7a2");
  px(ctx, 720, 126, 76, 22, "#d8b98a");
  px(ctx, 727, 131, 8, 11, "#fff4de");
  px(ctx, 743, 131, 8, 11, "#fff4de");
  px(ctx, 759, 131, 8, 11, "#fff4de");
  px(ctx, 775, 131, 8, 11, "#fff4de");
  px(ctx, 720, 149, 76, 4, "#a48257");
  outlineRound(ctx, 824, 114, 42, 48, 6, "#d4a574", 3);
  px(ctx, 842, 114, 6, 48, C.terra);
  px(ctx, 828, 108, 34, 7, "#fff6e2");
  px(ctx, 834, 142, 12, 10, "#fff6e2");
  px(ctx, 810, 98, 6, 6, C.butter);
  px(ctx, 888, 102, 6, 6, C.butter);
  px(ctx, 892, 154, 6, 6, C.butter);
  px(ctx, 760, 102, 6, 6, C.butter);
}

function drawDesk(ctx, x, y, w, h = 64) {
  outlineRect(ctx, x, y, w, h, C.wood, 3);
  px(ctx, x + 6, y + 6, w - 12, 8, C.woodLight);
  px(ctx, x + 6, y + 14, w - 12, h - 20, "#b9855c");
  px(ctx, x + 12, y + 22, 46, 26, "#a4764d");
  px(ctx, x + 22, y + 33, 26, 4, C.woodDark);
  px(ctx, x + 12, y + 4, w - 24, 2, "rgba(74, 59, 47, 0.14)");
  // right drawer
  px(ctx, x + w - 62, y + 22, 48, 26, "#a4764d");
  px(ctx, x + w - 50, y + 33, 24, 4, C.woodDark);
}

function drawMonitorFrame(ctx, x, y) {
  outlineRect(ctx, x, y, 48, 36, "#3b3a36", 3);
  px(ctx, x + 6, y + 6, 36, 24, "#39453f");
  px(ctx, x + 6, y + 6, 36, 3, "#4a5852");
  px(ctx, x + 18, y + 36, 12, 6, C.outline);
  px(ctx, x + 10, y + 41, 28, 4, C.outline);
  px(ctx, x + 13, y + 42, 22, 2, "#6b6358");
}

function drawWorkerDesk(ctx) {
  outlineRound(ctx, 150, 270, 60, 28, 8, C.woodDark, 3);
  drawDesk(ctx, 70, 332, 220, 64);
  drawMonitorFrame(ctx, 226, 294);
  // keyboard
  px(ctx, 138, 340, 52, 12, C.outline);
  px(ctx, 141, 343, 46, 6, "#e9dcc5");
  px(ctx, 146, 345, 4, 2, "#a89b86");
  px(ctx, 154, 345, 4, 2, "#a89b86");
  px(ctx, 162, 345, 4, 2, "#a89b86");
  px(ctx, 170, 345, 4, 2, "#a89b86");
  // mug + sticky note
  px(ctx, 84, 342, 14, 14, C.outline);
  px(ctx, 86, 344, 10, 10, C.cream);
  px(ctx, 98, 346, 4, 6, C.outline);
  px(ctx, 206, 336, 14, 12, C.butter);
  px(ctx, 209, 339, 8, 2, "#fff6e2");
}

function drawHubDesk(ctx) {
  outlineRound(ctx, 378, 334, 184, 62, 12, "#cbbda4", 3);
  pixelRound(ctx, 384, 340, 172, 50, 8, "#d8ccb6");
  px(ctx, 384, 340, 172, 7, "#e6dcc8");
  // trays and papers
  outlineRect(ctx, 394, 354, 34, 26, C.cream, 2);
  px(ctx, 400, 360, 6, 3, C.sageDark);
  px(ctx, 410, 360, 12, 3, "#c9b99f");
  px(ctx, 400, 367, 6, 3, C.sageDark);
  px(ctx, 410, 367, 12, 3, "#c9b99f");
  px(ctx, 400, 374, 6, 3, C.butterDark);
  px(ctx, 410, 374, 10, 3, "#c9b99f");
  // colored folders
  px(ctx, 500, 352, 40, 8, C.terra);
  px(ctx, 504, 360, 40, 8, C.blue);
  px(ctx, 500, 368, 40, 8, C.sage);
  px(ctx, 500, 352, 40, 2, "rgba(255, 250, 240, 0.35)");
  px(ctx, 392, 346, 44, 5, "#b3a68e");
}

function drawReviewerDesk(ctx) {
  outlineRound(ctx, 740, 270, 60, 28, 8, C.woodDark, 3);
  drawDesk(ctx, 660, 332, 220, 64);
  drawMonitorFrame(ctx, 678, 294);
  // keyboard
  px(ctx, 750, 340, 52, 12, C.outline);
  px(ctx, 753, 343, 46, 6, "#e9dcc5");
  px(ctx, 758, 345, 4, 2, "#a89b86");
  px(ctx, 766, 345, 4, 2, "#a89b86");
  px(ctx, 774, 345, 4, 2, "#a89b86");
  px(ctx, 782, 345, 4, 2, "#a89b86");
  // review papers + red pen + mug
  px(ctx, 818, 344, 34, 22, C.outline);
  px(ctx, 821, 347, 28, 16, C.paper);
  px(ctx, 826, 351, 16, 2, "#c8b79b");
  px(ctx, 826, 356, 12, 2, "#d8c8ad");
  px(ctx, 852, 347, 3, 18, C.terra);
  px(ctx, 852, 363, 3, 4, C.terracottaDark || C.terraDark);
  px(ctx, 864, 340, 14, 14, C.outline);
  px(ctx, 866, 342, 10, 10, C.blueLight);
  px(ctx, 862, 344, 4, 6, C.outline);
}

function drawSecurityCorner(ctx) {
  // soft blue mat
  pixelRound(ctx, 690, 460, 198, 108, 16, "#cfdceb");
  pixelRound(ctx, 700, 470, 178, 88, 12, C.bluePale);
  // cabinet with shield
  outlineRect(ctx, 700, 478, 44, 48, "#bfae92", 3);
  px(ctx, 706, 484, 32, 12, "#a9997e");
  px(ctx, 716, 488, 16, 4, C.butterDark);
  px(ctx, 712, 492, 24, 12, C.butter);
  px(ctx, 716, 504, 16, 8, C.sageDark);
  px(ctx, 720, 512, 8, 6, C.sageDark);
  px(ctx, 708, 520, 28, 4, "#8f7e66");
  // cushion
  outlineRound(ctx, 756, 522, 78, 26, 10, "#b7cbe0", 3);
  px(ctx, 766, 530, 58, 4, "#cddcec");
}

function drawHumanCorner(ctx) {
  // rug
  pixelRound(ctx, 84, 466, 196, 108, 16, C.rosePale);
  pixelRound(ctx, 96, 476, 174, 90, 12, "#f7e3e5");

  // side table + mug
  outlineRect(ctx, 46, 524, 34, 22, C.wood, 3);
  px(ctx, 51, 528, 24, 14, "#e7d7bd");
  px(ctx, 56, 514, 14, 14, C.outline);
  px(ctx, 58, 516, 10, 10, C.cream);
  px(ctx, 70, 518, 4, 6, C.outline);

  // floor lamp
  px(ctx, 250, 546, 38, 6, C.outline);
  px(ctx, 255, 549, 28, 3, "#6b5f52");
  px(ctx, 264, 488, 6, 60, C.outline);
  px(ctx, 266, 490, 3, 56, "#b3a28a");
  px(ctx, 258, 466, 18, 6, C.outline);
  px(ctx, 255, 472, 24, 6, "#d9b45b");
  px(ctx, 252, 478, 30, 6, C.butter);
  px(ctx, 249, 484, 36, 6, "#e0ad37");

  // armchair backrest
  outlineRound(ctx, 108, 482, 126, 42, 12, "#c97b88", 3);
  pixelRound(ctx, 116, 489, 110, 27, 9, C.roseLight);
  px(ctx, 142, 493, 6, 6, "#d98b9a");
  px(ctx, 194, 493, 6, 6, "#d98b9a");
  // seat
  outlineRound(ctx, 102, 512, 138, 44, 12, "#c97b88", 3);
  pixelRound(ctx, 110, 519, 122, 28, 8, "#e3a0ac");
  // armrests
  outlineRound(ctx, 86, 510, 30, 42, 8, C.rose, 3);
  pixelRound(ctx, 92, 516, 18, 28, 6, C.roseLight);
  outlineRound(ctx, 224, 510, 30, 42, 8, C.rose, 3);
  pixelRound(ctx, 230, 516, 18, 28, 6, C.roseLight);
  // pillow
  outlineRound(ctx, 184, 496, 36, 28, 8, C.butterLight, 2);
  px(ctx, 198, 504, 6, 6, C.butter);
  // legs
  px(ctx, 112, 553, 12, 8, C.outline);
  px(ctx, 220, 553, 12, 8, C.outline);
}

function drawCat(ctx) {
  // cushion
  outlineRound(ctx, 436, 498, 68, 46, 12, "#f0d9cf", 3);
  pixelRound(ctx, 443, 505, 54, 32, 8, "#f8e8e1");
  px(ctx, 448, 510, 8, 4, "#e7c8bc");
  px(ctx, 480, 532, 10, 4, "#e7c8bc");

  // tail
  outlineRect(ctx, 490, 524, 22, 10, "#e0a05e", 3);
  px(ctx, 493, 527, 12, 4, "#e9b273");
  // body
  outlineRound(ctx, 462, 510, 36, 24, 8, "#e0a05e", 3);
  px(ctx, 466, 520, 22, 3, "#c48244");
  px(ctx, 466, 527, 16, 3, "#c48244");
  px(ctx, 482, 514, 4, 14, "#c48244");
  // ears + head
  outlineRect(ctx, 449, 503, 10, 10, "#e0a05e", 3);
  outlineRect(ctx, 466, 503, 10, 10, "#e0a05e", 3);
  outlineRound(ctx, 451, 508, 26, 22, 8, "#e0a05e", 3);
  px(ctx, 453, 513, 5, 3, "#c48244");
  px(ctx, 469, 513, 5, 3, "#c48244");
  px(ctx, 457, 520, 4, 2, C.outline);
  px(ctx, 466, 520, 4, 2, C.outline);
  px(ctx, 461, 524, 4, 2, C.rose);
}

function drawBackground() {
  const layer = document.createElement("canvas");
  layer.width = W;
  layer.height = H;
  const ctx = layer.getContext("2d");
  ctx.imageSmoothingEnabled = false;
  drawRoom(ctx);
  drawRug(ctx);
  drawLanes(ctx);
  drawTopStations(ctx);
  drawWorkerDesk(ctx);
  drawHubDesk(ctx);
  drawReviewerDesk(ctx);
  drawSecurityCorner(ctx);
  drawHumanCorner(ctx);
  drawCat(ctx);
  drawPlant(ctx, 40, 74);
  drawPlant(ctx, 328, 478);
  drawPlant(ctx, 610, 482);
  drawPlant(ctx, 892, 62);
  return layer;
}

/* ---------- Characters ---------- */

function drawPerson(ctx, spec, cx, headTop, state, now, reduced) {
  const asleep = state === "asleep";
  const working = state === "working";
  const bob = !reduced && working && Math.sin(now / 260) > 0.55 ? -1 : 0;
  const hy = headTop + (asleep ? 3 : 0) + bob;
  const typing = working && !reduced ? Math.floor(now / 170) % 2 : 0;
  const blink = !reduced && !asleep && (now % 4300) > 4170;

  // body
  px(ctx, cx - 18, hy + 27, 36, 32, C.outline);
  px(ctx, cx - 15, hy + 30, 30, 26, spec.top);
  px(ctx, cx - 15, hy + 50, 30, 6, spec.topDark);
  if (spec.apron) {
    px(ctx, cx - 12, hy + 30, 24, 5, spec.apron);
    px(ctx, cx - 9, hy + 32, 18, 24, spec.apron);
    px(ctx, cx - 6, hy + 43, 12, 6, spec.topDark);
    px(ctx, cx - 6, hy + 43, 12, 2, "#e5d2b3");
  } else if (spec.hairStyle === "cap") {
    px(ctx, cx - 12, hy + 30, 24, 6, spec.cap);
    px(ctx, cx - 12, hy + 36, 24, 3, "#2c3c52");
    px(ctx, cx - 3, hy + 31, 6, 4, C.butter);
    px(ctx, cx - 3, hy + 44, 6, 6, spec.topDark);
  } else {
    px(ctx, cx - 9, hy + 30, 18, 5, "#eef3f8");
    px(ctx, cx, hy + 36, 3, 16, spec.topDark);
  }

  // arms and hands
  const leftLift = typing === 0 ? 0 : 3;
  const rightLift = typing === 1 ? 0 : 3;
  px(ctx, cx - 27, hy + 30, 12, 25, C.outline);
  px(ctx, cx - 24, hy + 33, 6, 19, spec.top);
  px(ctx, cx - 24, hy + 49, 6, 3, spec.topDark);
  px(ctx, cx - 28, hy + 53 + leftLift, 10, 10, C.outline);
  px(ctx, cx - 25, hy + 56 + leftLift, 4, 4, spec.skin);

  px(ctx, cx + 15, hy + 30, 12, 25, C.outline);
  px(ctx, cx + 18, hy + 33, 6, 19, spec.top);
  px(ctx, cx + 18, hy + 49, 6, 3, spec.topDark);
  px(ctx, cx + 18, hy + 53 + rightLift, 10, 10, C.outline);
  px(ctx, cx + 21, hy + 56 + rightLift, 4, 4, spec.skin);

  // hair behind head
  if (spec.hairStyle === "bun") {
    px(ctx, cx - 6, hy - 10, 12, 10, C.outline);
    px(ctx, cx - 3, hy - 7, 6, 6, spec.hair);
    px(ctx, cx - 3, hy - 1, 6, 3, C.butter);
  } else if (spec.hairStyle === "pony") {
    px(ctx, cx + 12, hy + 9, 9, 18, C.outline);
    px(ctx, cx + 15, hy + 12, 3, 12, spec.hair);
    px(ctx, cx + 11, hy + 8, 6, 4, C.terracotta || C.terra);
  }

  // head
  px(ctx, cx - 15, hy, 30, 27, C.outline);
  px(ctx, cx - 12, hy + 3, 24, 21, spec.skin);
  px(ctx, cx - 12, hy + 21, 24, 3, spec.skinShade);

  if (spec.hairStyle === "cap") {
    px(ctx, cx - 15, hy, 30, 6, spec.hair);
    px(ctx, cx - 15, hy + 6, 6, 9, spec.hair);
    px(ctx, cx + 9, hy + 6, 6, 9, spec.hair);
    px(ctx, cx - 15, hy - 3, 30, 9, C.outline);
    px(ctx, cx - 12, hy, 24, 6, spec.cap);
    px(ctx, cx - 18, hy + 3, 36, 4, C.outline);
    px(ctx, cx - 15, hy + 6, 30, 2, spec.cap);
    px(ctx, cx - 3, hy + 8, 6, 3, C.butter);
  } else {
    px(ctx, cx - 12, hy + 3, 24, 6, spec.hair);
    px(ctx, cx - 15, hy + 6, 6, 9, spec.hair);
    px(ctx, cx + 9, hy + 6, 6, 9, spec.hair);
    if (spec.hairStyle === "pony") {
      px(ctx, cx - 12, hy + 3, 18, 6, spec.hair);
      px(ctx, cx + 3, hy + 9, 6, 3, spec.hair);
    } else {
      px(ctx, cx - 9, hy + 6, 6, 3, spec.hair);
    }
  }

  // eyes, glasses, mouth
  if (asleep) {
    px(ctx, cx - 9, hy + 14, 6, 2, C.ink);
    px(ctx, cx + 3, hy + 14, 6, 2, C.ink);
  } else if (blink) {
    px(ctx, cx - 9, hy + 14, 3, 2, C.ink);
    px(ctx, cx + 6, hy + 14, 3, 2, C.ink);
  } else {
    px(ctx, cx - 9, hy + 12, 3, 3, C.ink);
    px(ctx, cx + 6, hy + 12, 3, 3, C.ink);
  }
  px(ctx, cx - 12, hy + 18, 3, 3, "#efa48f");
  px(ctx, cx + 9, hy + 18, 3, 3, "#efa48f");
  if (spec.glasses) {
    px(ctx, cx - 12, hy + 9, 12, 2, spec.glasses);
    px(ctx, cx - 12, hy + 16, 12, 2, spec.glasses);
    px(ctx, cx - 12, hy + 9, 2, 9, spec.glasses);
    px(ctx, cx - 2, hy + 9, 2, 9, spec.glasses);
    px(ctx, cx, hy + 9, 12, 2, spec.glasses);
    px(ctx, cx, hy + 16, 12, 2, spec.glasses);
    px(ctx, cx + 10, hy + 9, 2, 9, spec.glasses);
  }
  px(ctx, cx - 3, hy + 21, 6, 2, C.ink);
}

function drawRuntime(ctx, cx, bottomY, status, now, reduced) {
  const top = bottomY - 44;
  const working = status === "working";
  const waiting = status === "waiting";
  const error = status === "error";
  const done = status === "done";
  const pulse = !reduced && (working || waiting) ? Math.floor(now / 400) % 2 : 0;
  const bob = !reduced && working ? (Math.sin(now / 230) > 0.6 ? -2 : 0) : 0;
  const y = top + bob;
  const bulb = error ? C.terra : waiting ? C.terra : done ? C.sage : working ? (pulse ? C.butter : "#f7dc8b") : C.blueLight;
  const eye = error ? "#f08b73" : waiting ? C.butter : "#a9d2b0";

  // antenna
  px(ctx, cx - 2, y - 9, 4, 10, C.outline);
  px(ctx, cx - 2, y - 8, 2, 8, "#a8a096");
  px(ctx, cx - 6, y - 16, 12, 12, C.outline);
  px(ctx, cx - 4, y - 14, 8, 8, bulb);
  px(ctx, cx - 4, y - 14, 3, 3, working || waiting ? C.cream : "rgba(255,250,240,0.42)");

  // ears
  px(ctx, cx - 21, y + 7, 6, 10, C.outline);
  px(ctx, cx + 15, y + 7, 6, 10, C.outline);
  px(ctx, cx - 19, y + 9, 3, 6, C.terra);
  px(ctx, cx + 16, y + 9, 3, 6, C.terra);

  // head
  outlineRound(ctx, cx - 17, y, 34, 24, 6, "#e8dcc8", 3);
  px(ctx, cx - 11, y + 6, 22, 12, "#3f4a43");
  if (waiting) {
    px(ctx, cx - 8, y + 13, 6, 2, eye);
    px(ctx, cx + 2, y + 13, 6, 2, eye);
  } else if (status === "idle" && !reduced && now % 5000 > 4860) {
    px(ctx, cx - 8, y + 12, 6, 2, eye);
    px(ctx, cx + 2, y + 12, 6, 2, eye);
  } else {
    px(ctx, cx - 8, y + 9, 6, 6, eye);
    px(ctx, cx + 2, y + 9, 6, 6, eye);
  }

  // body
  outlineRound(ctx, cx - 14, y + 24, 28, 20, 6, "#cfd8d3", 3);
  px(ctx, cx - 3, y + 30, 6, 6, error || waiting ? C.terra : working ? C.butter : C.sage);
  px(ctx, cx - 12, y + 44, 10, 4, C.outline);
  px(ctx, cx + 2, y + 44, 10, 4, C.outline);
  px(ctx, cx - 12, y + 44, 10, 2, "#9a9388");
  px(ctx, cx + 2, y + 44, 10, 2, "#9a9388");
}

function drawFolder(ctx, x, y, tone, scale = 1) {
  const palette = {
    normal: { paper: "#fff3da", band: C.terra },
    bad: { paper: "#fbdcd4", band: C.terraDark },
    good: { paper: "#e4f0dc", band: C.sageDark },
    wait: { paper: "#faecc8", band: C.butterDark },
  }[tone] || { paper: "#fff3da", band: C.terra };
  const w = 18 * scale;
  const h = 14 * scale;
  px(ctx, x, y, w, h, C.outline);
  px(ctx, x + 2 * scale, y + 2 * scale, w - 4 * scale, h - 4 * scale, palette.paper);
  px(ctx, x + 2 * scale, y + 2 * scale, w - 4 * scale, 3 * scale, palette.band);
  px(ctx, x + 7 * scale, y + 5 * scale, 4 * scale, 7 * scale, palette.band);
}

function drawZ(ctx, x, y, size, alpha, color) {
  ctx.save();
  ctx.globalAlpha = alpha;
  for (let row = 0; row < Z_MAP.length; row += 1) {
    for (let col = 0; col < Z_MAP[row].length; col += 1) {
      if (Z_MAP[row][col] === "1") px(ctx, x + col * size, y + row * size, size, size, color);
    }
  }
  ctx.restore();
}

/* ---------- Screens, lamps, highlights ---------- */

const SCREEN_WORKER = { x: 232, y: 297, w: 36, h: 24 };
const SCREEN_REVIEWER = { x: 684, y: 296, w: 36, h: 24 };

function drawScreen(ctx, rect, active, accent, now, reduced) {
  px(ctx, rect.x, rect.y, rect.w, rect.h, active ? "#f6efdc" : "#39453f");
  if (!active) {
    px(ctx, rect.x + 3, rect.y + 3, 7, 2, "#4b5a53");
    return;
  }
  px(ctx, rect.x, rect.y, rect.w, 5, accent);
  const step = reduced ? 0 : Math.floor(now / 480) % 3;
  const rows = [
    [5, 18, 9],
    [5, 12, 16],
    [5, 22, 7],
  ][step];
  const colors = [C.sageDark, C.terra, C.blueDark];
  for (let i = 0; i < rows.length; i += 1) {
    px(ctx, rect.x + 4, rect.y + 9 + i * 5, Math.min(rows[i], rect.w - 8), 3, colors[i % colors.length]);
  }
}

function drawHighlights(ctx, snapshot, now, reduced) {
  const stage = snapshot?.stage;
  const selectedStation = stage && snapshot.mode === "live" ? FLOW_STATION[stage.flowStep] : null;
  const pulse = !reduced ? 0.04 * (0.5 + 0.5 * Math.sin(now / 420)) : 0;
  if (selectedStation === "worker") {
    pixelRound(ctx, 132, 252, 98, 94, 16, `rgba(226, 114, 91, ${0.16 + pulse})`);
  } else if (selectedStation === "reviewer") {
    pixelRound(ctx, 722, 252, 98, 94, 16, `rgba(109, 143, 179, ${0.17 + pulse})`);
  } else if (selectedStation === "hub") {
    pixelRound(ctx, 410, 252, 120, 94, 16, `rgba(123, 166, 134, ${0.17 + pulse})`);
  } else if (selectedStation === "checks") {
    pixelRound(ctx, 374, 74, 192, 122, 16, `rgba(242, 193, 78, ${0.16 + pulse})`);
  } else if (selectedStation === "merge") {
    pixelRound(ctx, 694, 74, 196, 122, 16, `rgba(123, 166, 134, ${0.16 + pulse})`);
  } else if (selectedStation === "security") {
    pixelRound(ctx, 730, 456, 122, 106, 16, `rgba(242, 193, 78, ${0.17 + pulse})`);
  } else if (selectedStation === "human" && stage.wait) {
    pixelRound(ctx, 82, 458, 204, 114, 16, `rgba(242, 193, 78, ${0.18 + pulse})`);
  }
  // waiting lamp glow
  if (stage?.wait) {
    pixelRound(ctx, 228, 452, 76, 76, 18, "rgba(242, 193, 78, 0.12)");
    pixelRound(ctx, 242, 466, 48, 48, 12, "rgba(242, 193, 78, 0.14)");
    px(ctx, 252, 472, 24, 6, "#f7d77f");
    px(ctx, 249, 478, 30, 6, "#f2c14e");
    px(ctx, 255, 484, 24, 6, "#f7d77f");
  }
}

function drawMachineDetails(ctx, snapshot, now, reduced) {
  const checksActive = snapshot?.mode === "live" && snapshot.stage.flowStep === "checks";
  const mergeActive = snapshot?.mode === "live" && snapshot.stage.flowStep === "merge";
  const sockets = [493, 515, 537];
  const lit = [C.sage, C.butter, "#f08b73"];
  sockets.forEach((x, index) => {
    let color = "#7f8578";
    if (checksActive) {
      const position = reduced ? 0 : Math.floor(now / 330) % 3;
      color = position === index ? lit[index] : "#5f685f";
    }
    px(ctx, x, 107, 10, 10, color);
    if (checksActive && color !== "#5f685f") px(ctx, x + 2, 109, 3, 3, "rgba(255, 250, 240, 0.55)");
  });
  if (checksActive) {
    const step = reduced ? 0 : Math.floor(now / 420) % 3;
    px(ctx, 412, 114, 54, 22, "#40534a");
    px(ctx, 416, 118, 18 + step * 4, 3, C.sage);
    px(ctx, 416, 124, 28 - step * 3, 3, C.butter);
    px(ctx, 416, 130, 12 + step * 5, 3, "#c9bda7");
  }
  if (mergeActive) {
    const spark = reduced ? 1 : 0.4 + 0.6 * Math.abs(Math.sin(now / 260));
    ctx.save();
    ctx.globalAlpha = spark;
    px(ctx, 810, 96, 6, 6, C.butter);
    px(ctx, 888, 100, 6, 6, C.butter);
    px(ctx, 892, 152, 6, 6, C.terracotta || C.terra);
    px(ctx, 760, 100, 6, 6, C.sage);
    ctx.restore();
  }
  // security shield status
  const securityStatus = snapshot?.roles?.security?.status ?? "asleep";
  if (securityStatus !== "asleep") {
    const glow = securityStatus === "working" && !reduced ? 0.65 + 0.35 * Math.sin(now / 260) : 0.85;
    ctx.save();
    ctx.globalAlpha = glow;
    px(ctx, 716, 488, 16, 4, C.butter);
    px(ctx, 712, 492, 24, 12, securityStatus === "working" ? "#f7d06a" : C.butter);
    px(ctx, 716, 504, 16, 8, C.sageDark);
    px(ctx, 720, 512, 8, 6, C.sageDark);
    ctx.restore();
  }
}

function drawHubLight(ctx, snapshot, now, reduced) {
  const status = snapshot?.roles?.runtime?.status ?? "idle";
  const color =
    status === "working" ? (reduced || Math.floor(now / 380) % 2 === 0 ? C.butter : "#f7dc8b")
    : status === "waiting" ? C.terra
    : status === "error" ? C.terra
    : status === "done" ? C.sage
    : "#b7cbe0";
  px(ctx, 536, 373, 8, 6, color);
  px(ctx, 522, 373, 8, 6, status === "working" ? C.sage : "#b7cbe0");
}

/* ---------- Handoff animation ---------- */

function pointFor(id) {
  return STATIONS[id] || STATIONS.hub;
}

function samePoint(a, b) {
  return a.x === b.x && a.y === b.y;
}

function trimRoute(points) {
  const out = [];
  for (const point of points) {
    if (!point) continue;
    const last = out[out.length - 1];
    if (last && samePoint(last, point)) continue;
    out.push({ x: point.x, y: point.y });
  }
  return out;
}

function stationRoute(from, to) {
  const a = pointFor(from);
  const b = pointFor(to);
  if (samePoint(a, b)) return [{ x: a.x, y: a.y }];
  const points = [{ x: a.x, y: a.y }];
  const usesSecurity = from === "security" || to === "security";
  const usesHuman = from === "human" || to === "human";
  if (usesSecurity && from !== "hub" && to !== "hub") {
    points.push({ x: 906, y: a.y }, { x: 906, y: b.y });
  }
  if (usesHuman && from !== "hub" && to !== "hub") {
    points.push({ x: a.x, y: 456 }, { x: b.x, y: 456 });
  }
  points.push({ x: b.x, y: b.y });
  return trimRoute(points);
}

function buildHandoff(handoff) {
  const hub = pointFor("hub");
  const from = pointFor(handoff.from);
  const to = pointFor(handoff.to);
  const route = trimRoute([hub, ...stationRoute(handoff.from, handoff.to), hub]);
  if (route.length < 2) return null;
  let foundFrom = false;
  const segments = [];
  for (let i = 0; i < route.length - 1; i += 1) {
    const a = route[i];
    const b = route[i + 1];
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const duration = Math.max(0.10, Math.min(0.30, dist / 900));
    segments.push({ a, b, dist, duration });
  }
  // find carrying range along the route
  let fromIndex = -1;
  let toIndex = -1;
  for (let i = 0; i < route.length; i += 1) {
    if (!foundFrom && samePoint(route[i], from) && (i === 0 || !samePoint(route[i - 1], from))) {
      fromIndex = i;
      foundFrom = true;
    } else if (foundFrom && samePoint(route[i], to)) {
      toIndex = i;
      break;
    }
  }
  if (fromIndex < 0 || toIndex < 0) {
    fromIndex = 0;
    toIndex = route.length - 1;
  }
  const timeAt = [0];
  for (const segment of segments) timeAt.push(timeAt[timeAt.length - 1] + segment.duration);
  const carryFrom = timeAt[fromIndex] ?? 0;
  const carryTo = timeAt[toIndex] ?? timeAt[timeAt.length - 1];
  const total = timeAt[timeAt.length - 1] ?? 0;
  return { segments, total, carryFrom, carryTo, tone: handoff.tone || "normal", from: handoff.from, to: handoff.to, elapsed: 0 };
}

function positionOnHandoff(anim) {
  const travelled = Math.min(anim.elapsed, anim.total);
  let elapsedBefore = 0;
  for (let i = 0; i < anim.segments.length; i += 1) {
    const segment = anim.segments[i];
    const next = elapsedBefore + segment.duration;
    if (travelled <= next || i === anim.segments.length - 1) {
      const local = segment.duration > 0 ? Math.min(1, Math.max(0, (travelled - elapsedBefore) / segment.duration)) : 1;
      return {
        x: segment.a.x + (segment.b.x - segment.a.x) * local,
        y: segment.a.y + (segment.b.y - segment.a.y) * local,
        carrying: travelled >= anim.carryFrom - 0.01 && travelled <= anim.carryTo + 0.01,
      };
    }
    elapsedBefore = next;
  }
  return { x: STATIONS.hub.x, y: STATIONS.hub.y, carrying: false };
}

/* ---------- Scene factory ---------- */

export function createScene(canvas, options = {}) {
  const ctx = canvas.getContext("2d");
  const background = drawBackground();
  const onSelectRole = options.onSelectRole || (() => {});
  let snapshot = null;
  let selected = null;
  let handoff = null;
  let queue = [];
  let confetti = [];
  let lastFrame = performance.now();
  let raf = 0;
  let destroyed = false;

  const prefersReduced = () =>
    typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function spawnConfetti(now) {
    if (prefersReduced()) return;
    const origin = STATIONS.merge;
    for (let i = 0; i < 34; i += 1) {
      const angle = -Math.PI * (0.15 + Math.random() * 0.7);
      const speed = 90 + Math.random() * 170;
      confetti.push({
        x: origin.x + (Math.random() - 0.5) * 30,
        y: origin.y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 60,
        size: Math.random() > 0.55 ? 6 : 4,
        color: CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)],
        life: 1.3 + Math.random() * 0.5,
        age: 0,
        spin: Math.random() * 6,
        now,
      });
    }
  }

  function handleEvent(event) {
    if (!event || prefersReduced()) return;
    if (event.celebrate) spawnConfetti(performance.now());
    if (!event.handoff) return;
    const next = event.handoff;
    // question_asked + paused (or gate_requested + paused) arrive together:
    // the dispatcher only needs to walk to the human corner once.
    const waitAlreadyQueued =
      next.to === "human" && ((handoff && handoff.to === "human") || queue.some((item) => item.to === "human"));
    if (waitAlreadyQueued) return;
    queue.push(next);
    if (queue.length > 3) queue = queue.slice(-3);
  }

  function updateConfetti(dt) {
    for (const particle of confetti) {
      particle.age += dt;
      particle.vy += 340 * dt;
      particle.x += particle.vx * dt;
      particle.y += particle.vy * dt;
      particle.spin += dt * 5;
    }
    confetti = confetti.filter((particle) => particle.age < particle.life);
  }

  function updateHandoff(dt) {
    if (!handoff && queue.length > 0) {
      const next = queue.shift();
      handoff = buildHandoff(next);
    }
    if (!handoff) return;
    handoff.elapsed += dt;
    if (handoff.elapsed >= handoff.total) {
      handoff = null;
      if (queue.length > 0) {
        handoff = buildHandoff(queue.shift());
      }
    }
  }

  function draw(now) {
    const reduced = prefersReduced();
    const roles = snapshot?.roles ?? {
      runtime: { status: "idle" },
      worker: { status: "idle" },
      reviewer: { status: "idle" },
      security: { status: "asleep" },
    };
    ctx.clearRect(0, 0, W, H);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(background, 0, 0);

    drawHighlights(ctx, snapshot, now, reduced);
    drawMachineDetails(ctx, snapshot, now, reduced);
    drawHubLight(ctx, snapshot, now, reduced);

    // monitors
    drawScreen(ctx, SCREEN_WORKER, roles.worker.status === "working", C.terra, now, reduced);
    drawScreen(ctx, SCREEN_REVIEWER, roles.reviewer.status === "working", C.blue, now, reduced);

    // ambient cat Zzz
    if (!reduced) {
      const cycle = (now % 4200) / 4200;
      const a1 = Math.sin(Math.PI * cycle * 1.2);
      drawZ(ctx, 486 + cycle * 18, 500 - cycle * 22, 2, Math.max(0, a1) * 0.5, "#b49a86");
      const cycle2 = ((now + 1900) % 4200) / 4200;
      const a2 = Math.sin(Math.PI * cycle2 * 1.2);
      drawZ(ctx, 496 + cycle2 * 16, 494 - cycle2 * 20, 2, Math.max(0, a2) * 0.38, "#b49a86");
    }

    // characters
    drawPerson(ctx, PEOPLE.worker, 180, 272, roles.worker.status, now, reduced);
    drawPerson(ctx, PEOPLE.reviewer, 770, 272, roles.reviewer.status, now, reduced);
    drawPerson(ctx, PEOPLE.security, 790, 482, roles.security.status, now, reduced);

    // security sleeping Zzz
    if (roles.security.status === "asleep" && !reduced) {
      const cycle = (now % 3800) / 3800;
      const alpha = Math.sin(Math.PI * cycle * 1.15);
      drawZ(ctx, 812 + cycle * 16, 470 - cycle * 20, 2, Math.max(0, alpha) * 0.55, "#7c95b0");
    }

    // runtime either at hub or carrying a folder
    if (handoff) {
      const position = positionOnHandoff(handoff);
      const bob = reduced ? 0 : Math.sin(now / 90) * 1.6;
      drawRuntime(ctx, position.x, position.y + 22 + bob, "working", now, reduced);
      if (position.carrying) {
        drawFolder(ctx, position.x + 14, position.y + 2 + bob, handoff.tone);
      }
    } else {
      drawRuntime(ctx, STATIONS.hub.x, STATIONS.hub.y + 22, roles.runtime.status, now, reduced);
    }

    // static task marker at the active station when nothing is being carried
    const flow = snapshot?.stage?.flowStep;
    if (snapshot?.mode === "live" && flow && flow !== "idle" && MARKERS[flow] && !handoff) {
      const marker = MARKERS[flow];
      const float = reduced || flow === "done" ? 0 : Math.round(Math.sin(now / 380) * 2);
      const tone = snapshot.stage.wait ? "wait" : flow === "security" && snapshot.roles.security.status !== "working" ? "wait" : "normal";
      if (flow !== "done") {
        drawFolder(ctx, marker.x, marker.y + float, tone);
      }
    }

    // confetti
    for (const particle of confetti) {
      const fade = Math.max(0, 1 - particle.age / particle.life);
      ctx.save();
      ctx.globalAlpha = fade;
      px(ctx, particle.x, particle.y, particle.size, particle.size * (0.6 + 0.4 * Math.abs(Math.cos(particle.spin))), particle.color);
      ctx.restore();
    }
  }

  let active = true;

  function frame(now) {
    if (destroyed) return;
    const dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
    lastFrame = now;
    if (active && !document.hidden) {
      if (prefersReduced()) {
        handoff = null;
        queue = [];
        confetti = [];
      } else {
        updateHandoff(dt);
        updateConfetti(dt);
      }
      draw(now);
    }
    raf = requestAnimationFrame(frame);
  }

  function roleAt(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const x = ((clientX - rect.left) / rect.width) * W;
    const y = ((clientY - rect.top) / rect.height) * H;
    for (const box of HIT_BOXES) {
      if (x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h) return box.role;
    }
    return null;
  }

  function onClick(event) {
    const role = roleAt(event.clientX, event.clientY);
    if (role) onSelectRole(role, event);
  }

  function onMove(event) {
    canvas.classList.toggle("is-clickable", roleAt(event.clientX, event.clientY) !== null);
  }

  function onLeave() {
    canvas.classList.remove("is-clickable");
  }

  canvas.addEventListener("click", onClick);
  canvas.addEventListener("mousemove", onMove);
  canvas.addEventListener("mouseleave", onLeave);
  raf = requestAnimationFrame(frame);

  return {
    setSnapshot(next) {
      snapshot = next;
      if (next && next.mode === "empty") {
        queue = [];
        handoff = null;
      }
    },
    handleEvent,
    resetTransitions() {
      queue = [];
      handoff = null;
      confetti = [];
    },
    setSelected(role) {
      selected = role;
      canvas.dataset.selected = role || "";
    },
    setActive(next) {
      active = Boolean(next);
      if (active) lastFrame = performance.now();
    },
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf);
      canvas.removeEventListener("click", onClick);
      canvas.removeEventListener("mousemove", onMove);
      canvas.removeEventListener("mouseleave", onLeave);
    },
    _selected() {
      return selected;
    },
  };
}
