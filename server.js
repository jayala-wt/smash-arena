const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const app = express();
const server = http.createServer(app);
const io = new Server(server);
try {
  const { registerArtilleryNamespace } = require('./game-modes/artillery');
  registerArtilleryNamespace(io);
} catch (_) {}

const PORT = 3099;
app.use(express.static(path.join(__dirname, 'public')));
app.get('/ARTILLERY_V1_SPEC.md', (_req, res) => {
  res.sendFile(path.join(__dirname, 'ARTILLERY_V1_SPEC.md'));
});

// ── Constants ─────────────────────────────────────────────────────────────────
const MAP_W        = 800;
const MAP_H        = 600;
const PLAYER_R     = 15;
const BULLET_SPEED = 8;
const MOB_BULL_SPD = 3.5;
const PLAYER_DMG   = 20;
const RESPAWN_MS   = 3000;

// ── Mob types ─────────────────────────────────────────────────────────────────
const MOB_TYPES = {
  standard: { hp:60,  speed:1.4,  r:14, contactDmg:25, bulletDmg:15, shootRate:100, shoots:true,  points:100 },
  runner:   { hp:30,  speed:2.8,  r:10, contactDmg:12, bulletDmg:0,  shootRate:0,   shoots:false, points:50  },
  brute:    { hp:200, speed:0.65, r:20, contactDmg:45, bulletDmg:25, shootRate:200, shoots:true,  points:300 },
};
const COMBO_WINDOW = 2500;
const COLORS = ['#e74c3c','#3498db','#2ecc71','#f39c12','#9b59b6','#1abc9c','#e67e22','#e91e63'];

// ── Boss ──────────────────────────────────────────────────────────────────────
const BOSS_MAX_HP = 2000;
const BOSS_R      = 34;

function awardKill(pid, mobType, mx, my) {
  const p = players[pid];
  if (!p) return;
  const cfg = MOB_TYPES[mobType] || MOB_TYPES.standard;
  const now = Date.now();
  p.combo = (now - (p.lastKillTime || 0) < COMBO_WINDOW) ? Math.min(10, (p.combo || 1) + 1) : 1;
  p.lastKillTime = now;
  const points = cfg.points * p.combo;
  p.score = (p.score || 0) + points;
  io.emit('player-score', { id:pid, score:p.score, combo:p.combo, points, x:mx, y:my });
}

function pickMobType(wave) {
  const roll = Math.random();
  const runChance   = Math.min(0.40, Math.max(0, (wave - 1) * 0.06));
  const bruteChance = Math.min(0.25, Math.max(0, (wave - 2) * 0.05));
  if (roll < bruteChance)             return 'brute';
  if (roll < bruteChance + runChance) return 'runner';
  return 'standard';
}

// ── Diamond grid: row 0 = bottom/start, row 5 = top ──────────────────────────
// Each entry: [startCol, count]
const GRID_ROWS = [
  [2, 2],  // row 0: cols 2-3   (2 rooms — start)
  [1, 4],  // row 1: cols 1-4   (4 rooms)
  [0, 6],  // row 2: cols 0-5   (6 rooms)
  [0, 6],  // row 3: cols 0-5   (6 rooms)
  [1, 4],  // row 4: cols 1-4   (4 rooms)
  [2, 2],  // row 5: cols 2-3   (2 rooms — top)
];

function roomExists(row, col) {
  if (row < 0 || row >= GRID_ROWS.length) return false;
  const [s, n] = GRID_ROWS[row];
  return col >= s && col < s + n;
}

const DIR_OFFSETS = [
  { dr:1,  dc:0,  dir:'north', opp:'south' },
  { dr:-1, dc:0,  dir:'south', opp:'north' },
  { dr:0,  dc:1,  dir:'east',  opp:'west'  },
  { dr:0,  dc:-1, dir:'west',  opp:'east'  },
];

function getNeighborDirs(row, col) {
  const d = {};
  const room = roomMap[`${row},${col}`];
  if (!room || !room.connections) return d;
  if (room.connections.has('north') && roomExists(row+1, col)) d.north = { row:row+1, col };
  if (room.connections.has('south') && roomExists(row-1, col)) d.south = { row:row-1, col };
  if (room.connections.has('east')  && roomExists(row, col+1)) d.east  = { row, col:col+1 };
  if (room.connections.has('west')  && roomExists(row, col-1)) d.west  = { row, col:col-1 };
  return d;
}

const OPPOSITE = { north:'south', south:'north', east:'west', west:'east' };

// ── Room interior configs ──────────────────────────────────────────────────────
const ROOM_CONFIGS = [
  { name:'Entry Hall', walls:[
    { x:20,  y:20,  w:90, h:90 }, { x:690, y:20,  w:90, h:90 },
    { x:20,  y:490, w:90, h:90 }, { x:690, y:490, w:90, h:90 },
    { x:200, y:175, w:65, h:65 }, { x:535, y:175, w:65, h:65 },
    { x:200, y:360, w:65, h:65 }, { x:535, y:360, w:65, h:65 },
  ]},
  { name:'The Corridors', walls:[
    { x:60,  y:145, w:320, h:35 }, { x:60,  y:420, w:320, h:35 },
    { x:180, y:180, w:35,  h:240 }, { x:380, y:235, w:150, h:130 },
    { x:580, y:100, w:35,  h:140 }, { x:580, y:360, w:35,  h:140 },
  ]},
  { name:'The Bunkers', walls:[
    { x:70,  y:75,  w:140, h:110 }, { x:70,  y:415, w:140, h:110 },
    { x:290, y:195, w:110, h:85  }, { x:290, y:320, w:110, h:85  },
    { x:470, y:110, w:85,  h:270 },
  ]},
  { name:'The Gauntlet', walls:[
    { x:60,  y:75,  w:30, h:190 }, { x:170, y:335, w:30, h:190 },
    { x:290, y:75,  w:30, h:190 }, { x:400, y:335, w:30, h:190 },
    { x:510, y:75,  w:30, h:130 }, { x:510, y:395, w:30, h:130 },
    { x:140, y:255, w:110, h:90 }, { x:340, y:255, w:90,  h:90 },
  ]},
  { name:'The Fortress', walls:[
    { x:100, y:120, w:240, h:30 }, { x:460, y:120, w:190, h:30 },
    { x:100, y:450, w:240, h:30 }, { x:460, y:450, w:190, h:30 },
    { x:100, y:120, w:30,  h:170 }, { x:100, y:360, w:30,  h:120 },
    { x:275, y:230, w:190, h:140 },
    { x:640, y:140, w:30,  h:130 }, { x:640, y:330, w:30,  h:130 },
  ]},
  { name:'The Crossroads', walls:[
    { x:350, y:50,  w:100, h:160 }, { x:350, y:390, w:100, h:160 },
    { x:50,  y:260, w:160, h:80  }, { x:590, y:260, w:160, h:80  },
    { x:200, y:130, w:55,  h:55  }, { x:545, y:130, w:55,  h:55  },
    { x:200, y:415, w:55,  h:55  }, { x:545, y:415, w:55,  h:55  },
  ]},
  { name:'The Labyrinth', walls:[
    { x:80,  y:80,  w:30, h:220 }, { x:80,  y:80,  w:220, h:30 },
    { x:260, y:80,  w:30, h:160 }, { x:450, y:200, w:30,  h:220 },
    { x:450, y:200, w:180, h:30 }, { x:600, y:200, w:30,  h:140 },
    { x:200, y:380, w:220, h:30 }, { x:500, y:380, w:30,  h:150 },
  ]},
  { name:'Open Arena', walls:[
    { x:50,  y:50,  w:60, h:60 }, { x:690, y:50,  w:60, h:60 },
    { x:50,  y:490, w:60, h:60 }, { x:690, y:490, w:60, h:60 },
    { x:360, y:250, w:80, h:100 },
  ]},
];

// ── Door gap positions (centered on each border wall) ──────────────────────────
const DOOR_W = 80;
const DOOR_H = 80;
const DOOR_GAPS = {
  north: { x:(MAP_W-DOOR_W)/2, y:0,         w:DOOR_W, h:20 },
  south: { x:(MAP_W-DOOR_W)/2, y:MAP_H-20,  w:DOOR_W, h:20 },
  east:  { x:MAP_W-20,         y:(MAP_H-DOOR_H)/2, w:20, h:DOOR_H },
  west:  { x:0,                y:(MAP_H-DOOR_H)/2, w:20, h:DOOR_H },
};

// Clear zones — interior walls that overlap these are removed when that door is active
const DOOR_CLEAR = {
  north: { x:310, y:0,   w:180, h:100 },
  south: { x:310, y:500, w:180, h:100 },
  east:  { x:680, y:220, w:120, h:160 },
  west:  { x:0,   y:220, w:120, h:160 },
};

function rectsOverlap(a, b) {
  return a.x < b.x+b.w && a.x+a.w > b.x && a.y < b.y+b.h && a.y+a.h > b.y;
}

function buildRoomWalls(interiorWalls, neighborDirs, doorsLocked) {
  const walls = [];
  const g = DOOR_GAPS;

  // North (top) wall
  if (neighborDirs.north) {
    walls.push({ x:0, y:0, w:g.north.x, h:20 });
    walls.push({ x:g.north.x+g.north.w, y:0, w:MAP_W-(g.north.x+g.north.w), h:20 });
    if (doorsLocked) walls.push({ ...g.north, isDoor:true, dir:'north' });
  } else {
    walls.push({ x:0, y:0, w:MAP_W, h:20 });
  }

  // South (bottom) wall
  if (neighborDirs.south) {
    walls.push({ x:0, y:g.south.y, w:g.south.x, h:20 });
    walls.push({ x:g.south.x+g.south.w, y:g.south.y, w:MAP_W-(g.south.x+g.south.w), h:20 });
    if (doorsLocked) walls.push({ ...g.south, isDoor:true, dir:'south' });
  } else {
    walls.push({ x:0, y:MAP_H-20, w:MAP_W, h:20 });
  }

  // East (right) wall
  if (neighborDirs.east) {
    walls.push({ x:g.east.x, y:0, w:20, h:g.east.y });
    walls.push({ x:g.east.x, y:g.east.y+g.east.h, w:20, h:MAP_H-(g.east.y+g.east.h) });
    if (doorsLocked) walls.push({ ...g.east, isDoor:true, dir:'east' });
  } else {
    walls.push({ x:MAP_W-20, y:0, w:20, h:MAP_H });
  }

  // West (left) wall
  if (neighborDirs.west) {
    walls.push({ x:0, y:0, w:20, h:g.west.y });
    walls.push({ x:0, y:g.west.y+g.west.h, w:20, h:MAP_H-(g.west.y+g.west.h) });
    if (doorsLocked) walls.push({ ...g.west, isDoor:true, dir:'west' });
  } else {
    walls.push({ x:0, y:0, w:20, h:MAP_H });
  }

  // Strip any interior wall that blocks an active door corridor
  const activeClearZones = Object.keys(neighborDirs).map(d => DOOR_CLEAR[d]).filter(Boolean);
  const filtered = interiorWalls.filter(w => !activeClearZones.some(z => rectsOverlap(w, z)));
  walls.push(...filtered);
  return walls;
}

// ── Room map ──────────────────────────────────────────────────────────────────
const roomMap = {};

function placeShops(count = 3) {
  // Pick exactly `count` shops, no two adjacent, spread across rows 1-4
  const eligible = Object.values(roomMap)
    .filter(r => r.row >= 1 && r.row <= 4 && r.type === 'combat')
    .sort(() => Math.random() - 0.5);
  const placed = new Set();
  for (const room of eligible) {
    if (placed.size >= count) break;
    const { row: r, col: c } = room;
    const hasAdjacentShop = DIR_OFFSETS.some(({ dr, dc }) => placed.has(`${r+dr},${c+dc}`));
    if (!hasAdjacentShop) {
      room.type = 'shop';
      placed.add(`${r},${c}`);
    }
  }
}

function initRoomMap() {
  let ci = 0;
  for (let r = 0; r < GRID_ROWS.length; r++) {
    const [s, n] = GRID_ROWS[r];
    for (let c = s; c < s + n; c++) {
      const key = `${r},${c}`;
      roomMap[key] = {
        row:r, col:c,
        type: 'combat',
        configIdx: ci % ROOM_CONFIGS.length,
        cleared:false, visited:false,
      };
      ci++;
    }
  }
  roomMap['0,2'].type = 'combat';
  roomMap['0,3'].type = 'combat';
  for (const room of Object.values(roomMap)) {
    if (room.row === 5) room.type = 'boss';
  }
  placeShops(3);
}
initRoomMap();

function buildConnectionGraph() {
  for (const key of Object.keys(roomMap)) roomMap[key].connections = new Set();

  // Randomized DFS spanning tree — every room is reachable from (0,2)
  const visited = new Set();
  function dfs(r, c) {
    const key = `${r},${c}`;
    if (!roomMap[key] || visited.has(key)) return;
    visited.add(key);
    const shuffled = DIR_OFFSETS.slice().sort(() => Math.random() - 0.5);
    for (const { dr, dc, dir, opp } of shuffled) {
      const nKey = `${r+dr},${c+dc}`;
      if (roomMap[nKey] && !visited.has(nKey)) {
        roomMap[key].connections.add(dir);
        roomMap[nKey].connections.add(opp);
        dfs(r+dr, c+dc);
      }
    }
  }
  dfs(0, 2);

  // ~30% chance to add each non-spanning extra connection (creates loops/shortcuts)
  for (const room of Object.values(roomMap)) {
    const { row: r, col: c } = room;
    const key = `${r},${c}`;
    for (const { dr, dc, dir, opp } of DIR_OFFSETS) {
      const nKey = `${r+dr},${c+dc}`;
      if (roomMap[nKey] && !room.connections.has(dir) && Math.random() < 0.30) {
        roomMap[key].connections.add(dir);
        roomMap[nKey].connections.add(opp);
      }
    }
  }
}
buildConnectionGraph();

function getGridState() {
  return Object.values(roomMap).map(r => ({
    row:r.row, col:r.col, type:r.type, cleared:r.cleared, visited:r.visited,
    connections: [...(r.connections || [])],
  }));
}

function getRoomName(row, col) {
  const room = roomMap[`${row},${col}`];
  if (!room) return 'Unknown';
  if (room.type === 'shop') return 'Shop';
  if (room.type === 'boss') return 'Boss Chamber';
  return ROOM_CONFIGS[room.configIdx]?.name || `${row},${col}`;
}

// ── Power-ups ─────────────────────────────────────────────────────────────────
const POWERUP_TYPES = {
  speed:     { color:'#3498db', label:'SPD', duration:5000, dropChance:0.12 },
  rapidfire: { color:'#f1c40f', label:'RFR', duration:5000, dropChance:0.12 },
  health:    { color:'#2ecc71', label:'+HP', duration:0,    dropChance:0.16 },
};
const POWERUP_PICKUP_R = 18;
const POWERUP_EXPIRE   = 8000;

// ── Shop ──────────────────────────────────────────────────────────────────────
const SHOP_ITEMS = [
  { id:'dmg',      label:'DAMAGE UP',    desc:'+25% per shot',       baseCost:8,  maxLevel:5 },
  { id:'firerate', label:'RAPID FIRE',   desc:'-15% fire delay',     baseCost:10, maxLevel:5 },
  { id:'maxhp',    label:'MAX HEALTH',   desc:'+30 max HP + heal',   baseCost:12, maxLevel:4 },
  { id:'bulletspd',label:'BULLET SPEED', desc:'+20% projectile spd', baseCost:9,  maxLevel:4 },
];

function shopItemCost(itemId, level) {
  const item = SHOP_ITEMS.find(i => i.id === itemId);
  if (!item) return 999;
  return Math.floor(item.baseCost * (1 + level * 0.6));
}

function getShopSnapshot(player) {
  return SHOP_ITEMS.map(item => {
    const level = player.upgrades[item.id] || 0;
    return { id:item.id, label:item.label, desc:item.desc, level, maxLevel:item.maxLevel,
             cost: level >= item.maxLevel ? null : shopItemCost(item.id, level) };
  });
}

// ── State ─────────────────────────────────────────────────────────────────────
const players = {}, bullets = {}, mobs = {}, powerups = {}, coins = {};
const buffTimers = {};
let bulletId = 0, mobId = 0, powerupId = 0, coinId = 0, colorIdx = 0, sepTick = 0;
let wave = 0, waveActive = false;
let currentRoom = { row:0, col:2 };
let doorsOpen = false, transitioning = false;
let WALLS = [];
let boss = null, bossActive = false;

// ── Collision helpers ─────────────────────────────────────────────────────────
function circleHitsWall(x, y, r) {
  for (const w of WALLS) {
    const nearX = Math.max(w.x, Math.min(x, w.x + w.w));
    const nearY = Math.max(w.y, Math.min(y, w.y + w.h));
    if (Math.hypot(x - nearX, y - nearY) < r) return true;
  }
  return false;
}

function resolveMove(px, py, nx, ny, r) {
  if (!circleHitsWall(nx, ny, r)) return { x:nx, y:ny };
  if (!circleHitsWall(nx, py, r)) return { x:nx, y:py };
  if (!circleHitsWall(px, ny, r)) return { x:px, y:ny };
  return { x:px, y:py };
}

// ── Spawn helpers ─────────────────────────────────────────────────────────────
const SPAWN_ZONES = [
  { x:300, y:200, w:200, h:200 },
  { x:150, y:280, w:80,  h:80  },
  { x:330, y:100, w:140, h:60  },
  { x:330, y:440, w:140, h:60  },
];

function safeSpawn(r) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const zone = SPAWN_ZONES[Math.floor(Math.random() * SPAWN_ZONES.length)];
    const x = zone.x + Math.random() * zone.w;
    const y = zone.y + Math.random() * zone.h;
    if (!circleHitsWall(x, y, r)) return { x, y };
  }
  return { x:400, y:300 };
}

function spawnFromDir(fromDir, r) {
  // Push spawn center 90px inside the room from the door's inner edge so the
  // player never lands on the border wall or the locked door block (x/y 0-20).
  const opp = OPPOSITE[fromDir];
  const g = DOOR_GAPS[opp];
  const INSET = 90;
  let cx, cy;
  if (opp === 'west')  { cx = g.x + g.w + INSET; cy = g.y + g.h / 2; }
  else if (opp === 'east')  { cx = g.x - INSET;         cy = g.y + g.h / 2; }
  else if (opp === 'north') { cx = g.x + g.w / 2;       cy = g.y + g.h + INSET; }
  else                      { cx = g.x + g.w / 2;       cy = g.y - INSET; }
  for (let attempt = 0; attempt < 50; attempt++) {
    const x = cx + (Math.random() - 0.5) * 100;
    const y = cy + (Math.random() - 0.5) * 100;
    if (!circleHitsWall(x, y, r)) return { x, y };
  }
  return safeSpawn(r);
}

function edgeSpawn(r) {
  // Spawn mobs away from the entry door side
  const { row, col } = currentRoom;
  const dirs = Object.keys(getNeighborDirs(row, col));
  const candidates = [];
  if (!dirs.includes('north')) candidates.push(() => ({ x:100+Math.random()*600, y:30 }));
  if (!dirs.includes('south')) candidates.push(() => ({ x:100+Math.random()*600, y:570 }));
  if (!dirs.includes('east'))  candidates.push(() => ({ x:770, y:100+Math.random()*400 }));
  if (!dirs.includes('west'))  candidates.push(() => ({ x:30,  y:100+Math.random()*400 }));
  candidates.push(() => ({ x:80+Math.random()*80,  y:80+Math.random()*440 }));
  candidates.push(() => ({ x:640+Math.random()*80, y:80+Math.random()*440 }));
  for (let attempt = 0; attempt < 30; attempt++) {
    const pos = candidates[Math.floor(Math.random() * candidates.length)]();
    if (!circleHitsWall(pos.x, pos.y, r)) return pos;
  }
  return { x:400, y:30 };
}

// ── Mob factory & wave logic ──────────────────────────────────────────────────
function makeMob(type, pos, dormant=false) {
  const cfg = MOB_TYPES[type];
  const id  = ++mobId;
  mobs[id] = {
    id, type, x:pos.x, y:pos.y,
    health:cfg.hp, maxHealth:cfg.hp,
    r:cfg.r, spd:cfg.speed,
    cDmg:cfg.contactDmg, bDmg:cfg.bulletDmg,
    shoots:cfg.shoots, shootRate:cfg.shootRate,
    shootCooldown: cfg.shoots ? Math.floor(Math.random() * cfg.shootRate) : 0,
    contactCooldown:{},
    hugAngle:0, hugSign:1,
    dormant,
  };
  return id;
}

function spawnWave(n) {
  wave = n; waveActive = true;
  const count = n * 3 + 2;
  for (let i = 0; i < count; i++) {
    const type = pickMobType(n);
    const pos  = edgeSpawn(MOB_TYPES[type].r);
    const id   = makeMob(type, pos, false);
    io.emit('mob-spawned', { id, type, x:pos.x, y:pos.y, health:MOB_TYPES[type].hp, maxHealth:MOB_TYPES[type].hp });
  }
  io.emit('wave-start', { wave, count });
}

function preSpawnWave(n) {
  const count = n * 3 + 2;
  for (let i = 0; i < count; i++) {
    const type = pickMobType(n);
    const pos  = edgeSpawn(MOB_TYPES[type].r);
    makeMob(type, pos, true);
  }
  // One mini-boss guaranteed in row 3+
  if (currentRoom.row >= 3) {
    const mbType = Math.random() < 0.45 ? 'brute' : 'standard';
    const cfg = MOB_TYPES[mbType];
    const r2  = Math.ceil(cfg.r * 1.45);
    const pos = edgeSpawn(r2);
    const id  = ++mobId;
    mobs[id] = {
      id, type:mbType, x:pos.x, y:pos.y,
      health:cfg.hp * 3, maxHealth:cfg.hp * 3,
      r:r2, spd:cfg.speed * 0.85,
      cDmg:Math.floor(cfg.contactDmg * 1.5),
      bDmg:Math.floor(cfg.bulletDmg  * 1.5),
      shoots:cfg.shoots,
      shootRate:cfg.shoots ? Math.floor(cfg.shootRate * 0.6) : 0,
      shootCooldown:cfg.shoots ? Math.floor(Math.random() * cfg.shootRate) : 0,
      contactCooldown:{}, hugAngle:0, hugSign:1,
      dormant:true, isMiniboss:true,
    };
  }
}

function activateWave(n) {
  wave = n; waveActive = true;
  for (const m of Object.values(mobs)) m.dormant = false;
  io.emit('wave-activated', { wave:n, count:Object.keys(mobs).length });
}

function scatterCoins(n) {
  const count = 4 + n * 2;
  const spawned = [];
  for (let i = 0; i < count; i++) {
    const pos = safeSpawn(10);
    const id  = ++coinId;
    coins[id] = { id, x:pos.x, y:pos.y };
    spawned.push(coins[id]);
  }
  io.emit('coins-scattered', spawned);
}

function checkWaveEnd() {
  if (!waveActive || Object.keys(mobs).length > 0) return;
  waveActive = false;
  doorsOpen = true;
  transitioning = false;

  const { row, col } = currentRoom;
  const key = `${row},${col}`;
  if (roomMap[key]) roomMap[key].cleared = true;

  const neighborDirs = getNeighborDirs(row, col);
  const room = roomMap[key];
  const interior = room ? ROOM_CONFIGS[room.configIdx].walls : [];
  WALLS = buildRoomWalls(interior, neighborDirs, false);

  io.emit('wave-cleared', { wave });
  io.emit('door-opened', { walls:WALLS, dirs:Object.keys(neighborDirs) });
  io.emit('grid-updated', { gridState:getGridState() });
  scatterCoins(wave);

  const bonus = 500 * wave;
  for (const p of Object.values(players).filter(p => !p.dead)) {
    p.score = (p.score || 0) + bonus;
    io.emit('player-score', { id:p.id, score:p.score, combo:p.combo||1, points:bonus, x:400, y:300, isWaveBonus:true });
  }
}

function enterRoom(row, col, fromDir) {
  if (transitioning) return;
  transitioning = true;

  const key = `${row},${col}`;
  const room = roomMap[key];
  if (!room) { transitioning = false; return; }

  currentRoom = { row, col };
  doorsOpen = false;
  room.visited = true;

  const neighborDirs = getNeighborDirs(row, col);
  const isShop = room.type === 'shop';
  const isBoss = room.type === 'boss';
  const interior = (isShop || isBoss) ? [] : ROOM_CONFIGS[room.configIdx].walls;

  WALLS = buildRoomWalls(interior, neighborDirs, !isShop && !room.cleared);

  for (const k in mobs)     delete mobs[k];
  for (const k in bullets)  delete bullets[k];
  for (const k in powerups) delete powerups[k];
  for (const k in coins)    delete coins[k];

  const updatedPlayers = [];
  for (const p of Object.values(players)) {
    const sp = spawnFromDir(fromDir, PLAYER_R);
    p.x = sp.x; p.y = sp.y;
    if (p.dead) { p.dead = false; p.health = 50; }
    updatedPlayers.push({ id:p.id, x:p.x, y:p.y, health:p.health, dead:p.dead });
  }

  const gridState = getGridState();
  const name = getRoomName(row, col);

  if (isShop || room.cleared) {
    doorsOpen = true;
    WALLS = buildRoomWalls(isShop ? [] : interior, neighborDirs, false);
    const firstShopVisit = isShop && !room.cleared;
    room.cleared = true;
    if (firstShopVisit) scatterCoins(wave + 1);
    io.emit('room-changed', {
      row, col, name, walls:WALLS, players:updatedPlayers,
      mobs:[], dirs:Object.keys(neighborDirs), isShop, isBoss:false, gridState,
    });
    io.emit('door-opened', { walls:WALLS, dirs:Object.keys(neighborDirs) });
    io.emit('grid-updated', { gridState });
    transitioning = false;
  } else if (isBoss) {
    // Boss room — empty room, spawn boss after countdown
    io.emit('room-changed', {
      row, col, name, walls:WALLS, players:updatedPlayers,
      mobs:[], dirs:Object.keys(neighborDirs), isShop:false, isBoss:true, gridState,
    });
    io.emit('wave-incoming', { in:3 });
    setTimeout(() => {
      boss = {
        hp:BOSS_MAX_HP, maxHp:BOSS_MAX_HP,
        x:400, y:220,
        phase:1, attackTimer:0, spiralAngle:0, minionTimer:0,
        contactCooldown:{},
      };
      bossActive = true;
      transitioning = false;
      io.emit('boss-spawned', { hp:boss.hp, maxHp:boss.maxHp, x:boss.x, y:boss.y, phase:1 });
    }, 3000);
  } else {
    wave++;
    preSpawnWave(wave);
    const mobSnapshot = Object.values(mobs).map(m => ({
      id:m.id, type:m.type, x:m.x, y:m.y,
      health:m.health, maxHealth:m.maxHealth, dormant:true,
      isMiniboss: m.isMiniboss || false,
    }));
    io.emit('room-changed', {
      row, col, name, walls:WALLS, players:updatedPlayers,
      mobs:mobSnapshot, dirs:Object.keys(neighborDirs), isShop:false, isBoss:false, gridState,
    });
    io.emit('wave-incoming', { in:3 });
    setTimeout(() => activateWave(wave), 3000);
  }
}

// ── Power-up / player helpers ─────────────────────────────────────────────────
function spawnPowerup(x, y) {
  const types = Object.keys(POWERUP_TYPES);
  let type = null, acc = 0;
  const roll = Math.random();
  for (const t of types) {
    acc += POWERUP_TYPES[t].dropChance;
    if (roll < acc) { type = t; break; }
  }
  if (!type) return;
  const id = ++powerupId;
  powerups[id] = { id, type, x, y, spawnedAt:Date.now() };
  io.emit('powerup-spawned', powerups[id]);
  setTimeout(() => {
    if (powerups[id]) { delete powerups[id]; io.emit('powerup-expired', id); }
  }, POWERUP_EXPIRE);
}

function applyPowerup(pid, type) {
  const p = players[pid];
  if (!p) return;
  if (type === 'health') {
    p.health = Math.min(100, p.health + 40);
    io.emit('player-hit', { id:pid, health:p.health });
  } else {
    if (!buffTimers[pid]) buffTimers[pid] = {};
    if (buffTimers[pid][type]) clearTimeout(buffTimers[pid][type]);
    buffTimers[pid][type] = setTimeout(() => {
      if (buffTimers[pid]) delete buffTimers[pid][type];
      io.emit('player-buff-end', { id:pid, type });
    }, POWERUP_TYPES[type].duration);
    io.emit('player-buff', { id:pid, type, duration:POWERUP_TYPES[type].duration });
  }
}

function hurtPlayer(pid, dmg) {
  const p = players[pid];
  if (!p || p.dead) return;
  p.health = Math.max(0, p.health - dmg);
  io.emit('player-hit', { id:pid, health:p.health });
  if (p.health <= 0) {
    p.dead = true; p.combo = 1; p.lastKillTime = 0;
    io.emit('player-died', { id:pid, score:p.score });
    setTimeout(() => {
      if (!players[pid]) return;
      const sp = safeSpawn(PLAYER_R);
      Object.assign(players[pid], { dead:false, health:100, x:sp.x, y:sp.y });
      io.emit('player-respawned', players[pid]);
    }, RESPAWN_MS);
  }
}

// ── Boss AI ───────────────────────────────────────────────────────────────────
function tickBoss() {
  const targets = Object.values(players).filter(p => !p.dead);
  if (targets.length === 0) return;

  // Chase nearest player
  let nearest = null, nearDist = Infinity;
  for (const p of targets) {
    const d = Math.hypot(p.x - boss.x, p.y - boss.y);
    if (d < nearDist) { nearDist = d; nearest = p; }
  }
  const spd = boss.phase === 1 ? 0.75 : boss.phase === 2 ? 1.15 : 1.7;
  if (nearest && nearDist > BOSS_R + PLAYER_R + 2) {
    const dx = nearest.x - boss.x, dy = nearest.y - boss.y;
    const dist = Math.hypot(dx, dy);
    const res = resolveMove(boss.x, boss.y, boss.x + dx/dist*spd, boss.y + dy/dist*spd, BOSS_R);
    boss.x = res.x; boss.y = res.y;
  }

  // Contact damage
  const contactDmg = boss.phase === 1 ? 25 : boss.phase === 2 ? 38 : 55;
  const now = Date.now();
  for (const p of targets) {
    if (Math.hypot(p.x - boss.x, p.y - boss.y) < BOSS_R + PLAYER_R) {
      if (!boss.contactCooldown[p.id] || now - boss.contactCooldown[p.id] > 800) {
        boss.contactCooldown[p.id] = now;
        hurtPlayer(p.id, contactDmg);
      }
    }
  }

  // Phase transitions
  const hpPct = boss.hp / boss.maxHp;
  const newPhase = hpPct > 0.66 ? 1 : hpPct > 0.33 ? 2 : 3;
  if (newPhase !== boss.phase) {
    boss.phase = newPhase;
    io.emit('boss-phase', { phase:newPhase, hp:boss.hp, maxHp:boss.maxHp });
  }

  // Radial shot burst
  boss.attackTimer++;
  const attackRate = boss.phase === 1 ? 130 : boss.phase === 2 ? 85 : 55;
  if (boss.attackTimer >= attackRate) {
    boss.attackTimer = 0;
    const bulletCount = boss.phase === 1 ? 8 : boss.phase === 2 ? 12 : 16;
    const dmg = boss.phase === 3 ? 28 : 20;
    for (let i = 0; i < bulletCount; i++) {
      const angle = (Math.PI * 2 / bulletCount) * i + boss.spiralAngle;
      const id = ++bulletId;
      bullets[id] = { id, ownerId:'boss', x:boss.x, y:boss.y, dx:Math.cos(angle), dy:Math.sin(angle), life:130, isMob:true, dmg };
      io.emit('bullet-fired', bullets[id]);
    }
    boss.spiralAngle += boss.phase === 3 ? 0.45 : 0.25;
  }

  // Phase 3: spawn runners periodically
  if (boss.phase === 3) {
    boss.minionTimer = (boss.minionTimer || 0) + 1;
    if (boss.minionTimer >= 480) {
      boss.minionTimer = 0;
      for (let i = 0; i < 3; i++) {
        const pos = edgeSpawn(MOB_TYPES.runner.r);
        const id = makeMob('runner', pos, false);
        io.emit('mob-spawned', { id, type:'runner', x:pos.x, y:pos.y, health:MOB_TYPES.runner.hp, maxHealth:MOB_TYPES.runner.hp });
      }
    }
  }

  io.emit('boss-moved', { x:Math.round(boss.x), y:Math.round(boss.y) });
}

// ── Game tick ─────────────────────────────────────────────────────────────────
setInterval(() => {
  // Bullets
  for (const bid in bullets) {
    const b = bullets[bid];
    const spd = b.isMob ? MOB_BULL_SPD : BULLET_SPEED;
    const nx = b.x + b.dx * spd, ny = b.y + b.dy * spd;
    b.life--;
    if (b.life <= 0 || nx < 0 || nx > MAP_W || ny < 0 || ny > MAP_H || circleHitsWall(nx, ny, 4)) {
      delete bullets[bid]; io.emit('bullet-removed', bid); continue;
    }
    b.x = nx; b.y = ny;

    if (b.isMob) {
      for (const pid in players) {
        const p = players[pid];
        if (p.dead) continue;
        if (Math.hypot(p.x - b.x, p.y - b.y) < PLAYER_R + 5) {
          hurtPlayer(pid, b.dmg || 15);
          delete bullets[bid]; io.emit('bullet-removed', bid); break;
        }
      }
    } else {
      // Boss hit check
      if (boss && bossActive && Math.hypot(boss.x - b.x, boss.y - b.y) < BOSS_R + 5) {
        const dmgMult = 1 + 0.25 * (players[b.ownerId]?.upgrades?.dmg || 0);
        boss.hp -= Math.floor(PLAYER_DMG * dmgMult);
        io.emit('boss-hit', { hp:boss.hp, maxHp:BOSS_MAX_HP });
        if (players[b.ownerId]) awardKill(b.ownerId, 'standard', boss.x, boss.y);
        delete bullets[bid]; io.emit('bullet-removed', bid);
        if (boss.hp <= 0) {
          bossActive = false;
          const bx = boss.x, by = boss.y;
          boss = null;
          doorsOpen = true;
          const { row, col } = currentRoom;
          const room = roomMap[`${row},${col}`];
          if (room) room.cleared = true;
          const nd = getNeighborDirs(row, col);
          WALLS = buildRoomWalls([], nd, false);
          io.emit('boss-killed', { x:bx, y:by });
          io.emit('door-opened', { walls:WALLS, dirs:Object.keys(nd) });
          io.emit('grid-updated', { gridState:getGridState() });
          const scoreMap = {};
          for (const [id, p] of Object.entries(players)) {
            scoreMap[id] = { name:p.name, score:p.score, kills:p.kills, coins:p.coins };
          }
          io.emit('victory', { wave, scores:scoreMap });
        }
        continue;
      }
      for (const mid in mobs) {
        const m = mobs[mid];
        if (m.dormant) continue;
        if (Math.hypot(m.x - b.x, m.y - b.y) < m.r + 5) {
          const dmgMult = 1 + 0.25 * (players[b.ownerId]?.upgrades?.dmg || 0);
          m.health -= Math.floor(PLAYER_DMG * dmgMult);
          io.emit('mob-hit', { id:mid, health:m.health });
          if (m.health <= 0) {
            const mx = m.x, my = m.y, mtype = m.type;
            delete mobs[mid]; io.emit('mob-died', mid);
            if (players[b.ownerId]) {
              players[b.ownerId].kills++;
              io.emit('player-stat', { id:b.ownerId, kills:players[b.ownerId].kills });
              awardKill(b.ownerId, mtype, mx, my);
            }
            spawnPowerup(mx, my);
            checkWaveEnd();
          }
          delete bullets[bid]; io.emit('bullet-removed', bid); break;
        }
      }
    }
  }

  // Mob AI
  const mobUpdates = [];
  for (const mid in mobs) {
    const m = mobs[mid];
    if (m.dormant) continue;
    let target = null, bd = Infinity;
    for (const p of Object.values(players).filter(p => !p.dead)) {
      const d = Math.hypot(p.x - m.x, p.y - m.y);
      if (d < bd) { bd = d; target = p; }
    }
    if (!target) continue;

    const dx = target.x - m.x, dy = target.y - m.y;
    const dist = Math.hypot(dx, dy);

    if (dist > m.r + PLAYER_R) {
      // Angular wall-hug steering: rotate movement direction when blocked
      // instead of waiting 60 ticks and teleporting.
      if (m.hugAngle === undefined) { m.hugAngle = 0; m.hugSign = 1; }
      const baseAngle = Math.atan2(dy, dx);
      const moveAngle = baseAngle + m.hugAngle;
      const nx = m.x + Math.cos(moveAngle) * m.spd;
      const ny = m.y + Math.sin(moveAngle) * m.spd;
      const resolved = resolveMove(m.x, m.y, nx, ny, m.r);

      // Progress = how much actual movement aligns with direction-to-player
      const progress = (resolved.x - m.x) * (dx/dist) + (resolved.y - m.y) * (dy/dist);

      if (progress < 0.05) {
        // Not making progress (blocked OR sliding the wrong way along a wall)
        m.hugAngle += m.hugSign * 0.14;
        if (Math.abs(m.hugAngle) > Math.PI * 0.9) {
          m.hugSign *= -1;
          m.hugAngle = m.hugSign * 0.14;
        }
        // Still apply any sideways slide so mob isn't frozen
        if (resolved.x !== m.x || resolved.y !== m.y) {
          m.x = resolved.x; m.y = resolved.y;
          mobUpdates.push({ id:mid, x:Math.round(m.x), y:Math.round(m.y) });
        }
      } else {
        // Making real progress toward target — slowly release the hug
        m.x = resolved.x; m.y = resolved.y;
        m.hugAngle *= 0.95;
        if (Math.abs(m.hugAngle) < 0.02) m.hugAngle = 0;
        mobUpdates.push({ id:mid, x:Math.round(m.x), y:Math.round(m.y) });
      }
    } else {
      m.hugAngle = 0;
    }

    if (dist < m.r + PLAYER_R) {
      const now = Date.now();
      if (!m.contactCooldown[target.id] || now - m.contactCooldown[target.id] > 800) {
        m.contactCooldown[target.id] = now;
        hurtPlayer(target.id, m.cDmg);
      }
    }

    if (m.shoots) {
      m.shootCooldown--;
      if (m.shootCooldown <= 0) {
        m.shootCooldown = m.shootRate + Math.floor(Math.random() * Math.floor(m.shootRate * 0.8));
        if (dist > 0) {
          const id = ++bulletId;
          bullets[id] = { id, ownerId:mid, x:m.x, y:m.y, dx:dx/dist, dy:dy/dist, life:120, isMob:true, dmg:m.bDmg };
          io.emit('bullet-fired', bullets[id]);
        }
      }
    }
  }
  if (mobUpdates.length) io.emit('mobs-moved', mobUpdates);

  // Mob separation — throttled to every 3 ticks (O(n²) cost reduction)
  if (++sepTick % 3 === 0) {
    const mobArr = Object.values(mobs);
    const sepUpdates = [];
    for (let i = 0; i < mobArr.length; i++) {
      for (let j = i + 1; j < mobArr.length; j++) {
        const a = mobArr[i], b = mobArr[j];
        const sdx = a.x - b.x, sdy = a.y - b.y;
        const sd = Math.hypot(sdx, sdy);
        const minD = a.r + b.r + 2;
        if (sd < minD && sd > 0.01) {
          const push = (minD - sd) * 0.5;
          const nx = sdx / sd, ny = sdy / sd;
          const nax = a.x + nx * push, nay = a.y + ny * push;
          const nbx = b.x - nx * push, nby = b.y - ny * push;
          if (!circleHitsWall(nax, nay, a.r)) { a.x = nax; a.y = nay; sepUpdates.push({ id:a.id, x:Math.round(a.x), y:Math.round(a.y) }); }
          if (!circleHitsWall(nbx, nby, b.r)) { b.x = nbx; b.y = nby; sepUpdates.push({ id:b.id, x:Math.round(b.x), y:Math.round(b.y) }); }
        }
      }
    }
    if (sepUpdates.length) io.emit('mobs-moved', sepUpdates);
  }

  // Boss tick
  if (boss && bossActive) tickBoss();

  // Power-up pickup
  for (const puid in powerups) {
    const pu = powerups[puid];
    for (const pid in players) {
      const p = players[pid];
      if (p.dead) continue;
      if (Math.hypot(p.x - pu.x, p.y - pu.y) < POWERUP_PICKUP_R + PLAYER_R) {
        applyPowerup(pid, pu.type);
        delete powerups[puid];
        io.emit('powerup-collected', { id:puid, playerId:pid, type:pu.type });
        break;
      }
    }
  }

  // Coin pickup
  for (const cid in coins) {
    const c = coins[cid];
    for (const pid in players) {
      const p = players[pid];
      if (p.dead) continue;
      if (Math.hypot(p.x - c.x, p.y - c.y) < PLAYER_R + 12) {
        p.coins = (p.coins || 0) + 1;
        delete coins[cid];
        io.emit('coin-collected', { id:cid, playerId:pid, total:p.coins });
        break;
      }
    }
  }
}, 1000 / 60);

// ── Socket ────────────────────────────────────────────────────────────────────
io.on('connection', (socket) => {
  socket.on('join', (name) => {
    const safeName = String(name).trim().slice(0, 16) || 'Player';

    // Build initial walls if first player
    if (WALLS.length === 0) {
      const { row, col } = currentRoom;
      const nd = getNeighborDirs(row, col);
      const key = `${row},${col}`;
      const room = roomMap[key];
      WALLS = buildRoomWalls(room ? ROOM_CONFIGS[room.configIdx].walls : [], nd, true);
    }

    const sp = safeSpawn(PLAYER_R);
    players[socket.id] = {
      id:socket.id, name:safeName, x:sp.x, y:sp.y,
      color:COLORS[colorIdx++ % COLORS.length],
      health:100, maxHp:100, kills:0, score:0, coins:0, combo:1, lastKillTime:0, dead:false,
      facing:{ dx:1, dy:0 },
      upgrades:{ dmg:0, firerate:0, maxhp:0, bulletspd:0 },
    };

    const { row, col } = currentRoom;
    const nd = getNeighborDirs(row, col);
    socket.emit('init', {
      self:socket.id, players, bullets, mobs, powerups, coins,
      wave, waveActive, walls:WALLS,
      currentRoom, roomName:getRoomName(row, col),
      dirs:Object.keys(nd), doorsOpen,
      gridState:getGridState(),
    });
    socket.broadcast.emit('player-joined', players[socket.id]);

    if (!waveActive && !transitioning && Object.keys(mobs).length === 0 &&
        Object.values(players).filter(p => !p.dead).length === 1) {
      const key = `${currentRoom.row},${currentRoom.col}`;
      if (roomMap[key]) roomMap[key].visited = true;
      io.emit('grid-updated', { gridState:getGridState() });
      io.emit('wave-incoming', { in:3 });
      setTimeout(() => spawnWave(1), 3000);
    }
  });

  socket.on('move', ({ x, y }) => {
    const p = players[socket.id];
    if (!p || p.dead) return;
    const resolved = resolveMove(p.x, p.y, x, y, PLAYER_R);
    p.x = resolved.x; p.y = resolved.y;
    io.emit('player-moved', { id:socket.id, x:p.x, y:p.y });

    if (!doorsOpen || transitioning) return;
    const { row, col } = currentRoom;
    const dirs = getNeighborDirs(row, col);
    const g = DOOR_GAPS;

    if (dirs.east  && p.x > MAP_W - 16 && p.y > g.east.y  && p.y < g.east.y  + g.east.h)  enterRoom(row, col+1, 'east');
    if (dirs.west  && p.x < 16         && p.y > g.west.y  && p.y < g.west.y  + g.west.h)  enterRoom(row, col-1, 'west');
    if (dirs.north && p.y < 16         && p.x > g.north.x && p.x < g.north.x + g.north.w) enterRoom(row+1, col, 'north');
    if (dirs.south && p.y > MAP_H - 16 && p.x > g.south.x && p.x < g.south.x + g.south.w) enterRoom(row-1, col, 'south');
  });

  socket.on('face', ({ dx, dy }) => {
    const p = players[socket.id];
    if (!p) return;
    p.facing = { dx, dy };
    socket.broadcast.emit('player-faced', { id:socket.id, dx, dy });
  });

  socket.on('shoot', ({ dx, dy }) => {
    const p = players[socket.id];
    if (!p || p.dead) return;
    const len = Math.hypot(dx, dy);
    if (len === 0) return;
    const id = ++bulletId;
    bullets[id] = { id, ownerId:socket.id, x:p.x, y:p.y, dx:dx/len, dy:dy/len, life:90, isMob:false };
    io.emit('bullet-fired', bullets[id]);
  });

  socket.on('ping_check', () => socket.emit('pong_check'));

  socket.on('shop-open', () => {
    const p = players[socket.id];
    if (!p) return;
    const { row, col } = currentRoom;
    if (roomMap[`${row},${col}`]?.type !== 'shop') return;
    socket.emit('shop-items', getShopSnapshot(p));
  });

  socket.on('shop-buy', (itemId) => {
    const p = players[socket.id];
    if (!p) return;
    const { row, col } = currentRoom;
    if (roomMap[`${row},${col}`]?.type !== 'shop') return;
    const item = SHOP_ITEMS.find(i => i.id === itemId);
    if (!item) return;
    const level = p.upgrades[itemId] || 0;
    if (level >= item.maxLevel) return;
    const cost = shopItemCost(itemId, level);
    if ((p.coins || 0) < cost) return;

    p.coins -= cost;
    p.upgrades[itemId] = level + 1;

    if (itemId === 'maxhp') {
      p.maxHp = (p.maxHp || 100) + 30;
      p.health = Math.min(p.health + 30, p.maxHp);
      io.emit('player-hit', { id:socket.id, health:p.health });
    }

    const statChanges = {
      dmgMult:       1 + 0.25 * p.upgrades.dmg,
      fireRateMult:  Math.pow(0.85, p.upgrades.firerate),
      bulletSpdMult: 1 + 0.20 * p.upgrades.bulletspd,
      maxHp:         p.maxHp,
      health:        p.health,
    };

    socket.emit('shop-bought', {
      itemId, newLevel: p.upgrades[itemId],
      remainingCoins: p.coins,
      shopItems: getShopSnapshot(p),
      statChanges,
    });
    io.emit('coin-collected', { id:`shop_${socket.id}`, playerId:socket.id, total:p.coins });
  });

  socket.on('disconnect', () => {
    if (buffTimers[socket.id]) {
      for (const t of Object.values(buffTimers[socket.id])) clearTimeout(t);
      delete buffTimers[socket.id];
    }
    delete players[socket.id];
    io.emit('player-left', socket.id);
    if (Object.keys(players).length === 0) {
      for (const k in mobs)     delete mobs[k];
      for (const k in bullets)  delete bullets[k];
      for (const k in powerups) delete powerups[k];
      for (const k in coins)    delete coins[k];
      io.emit('mobs-cleared');
      waveActive = false; wave = 0;
      currentRoom = { row:0, col:2 };
      doorsOpen = false; transitioning = false;
      boss = null; bossActive = false;
      // Reset room map for fresh run with a new random layout
      for (const key in roomMap) {
        roomMap[key].cleared = false;
        roomMap[key].visited = false;
      }
      buildConnectionGraph();
      placeShops(3);
      WALLS = [];
    }
  });
});

server.listen(PORT, () => console.log(`Game server running on port ${PORT}`));
