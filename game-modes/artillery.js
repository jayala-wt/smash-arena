function registerArtilleryNamespace(io) {
  const nsp = io.of('/artillery');
  const players = {};
  let botCounter = 1;
  let match = null;
  let turnTimer = null;
  let botTurnTimer = null;
  let autoStartTimer = null;

  const TURN_MS = 25000;
  const WIDTH = 960;
  const HEIGHT = 540;
  const UNIT_RADIUS = 14;
  const MOVE_STEP = 6;
  const MOVE_MAX_DISTANCE = 84;
  const GRAVITY = 0.22;
  const WIND_ACCEL = 0.03;
  const MIN_PITCH = 15;
  const MAX_PITCH = 85;
  const MIN_POWER = 8;
  const MAX_POWER = 26;
  const BLAST_RADIUS = 72;
  const PROJECTILE_RADIUS = 4;
  const FALL_DAMAGE_START = 26;
  const MAP_FLOOR_Y = HEIGHT - 2;

  const WEAPONS = {
    normal: {
      key: 'normal',
      label: 'NORMAL',
      blastRadius: 72,
      craterRadius: 42,
      damage: 58,
      knockback: 0.12,
      powerScale: 1,
    },
    heavy: {
      key: 'heavy',
      label: 'HEAVY',
      blastRadius: 96,
      craterRadius: 56,
      damage: 74,
      knockback: 0.19,
      powerScale: 0.92,
    },
  };

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function clearTimers() {
    if (turnTimer) clearTimeout(turnTimer);
    if (botTurnTimer) clearTimeout(botTurnTimer);
    if (autoStartTimer) clearTimeout(autoStartTimer);
    turnTimer = null;
    botTurnTimer = null;
    autoStartTimer = null;
  }

  function getRoster() {
    return Object.values(players).sort((a, b) => {
      if (a.team !== b.team) return a.team.localeCompare(b.team);
      if (a.isBot !== b.isBot) return Number(a.isBot) - Number(b.isBot);
      return a.joinedAt - b.joinedAt;
    });
  }

  function getTeamCounts() {
    return getRoster().reduce((acc, player) => {
      acc[player.team] = (acc[player.team] || 0) + 1;
      return acc;
    }, { A: 0, B: 0 });
  }

  function pickTeam() {
    const counts = getTeamCounts();
    return counts.A <= counts.B ? 'A' : 'B';
  }

  function buildLobbyState() {
    const teamCounts = getTeamCounts();
    const roster = getRoster();
    const readyCount = roster.filter(player => player.ready).length;
    const hasBothTeams = teamCounts.A > 0 && teamCounts.B > 0;

    return {
      phase: match ? match.phase : 'lobby',
      players: roster,
      teamCounts,
      readyCount,
      canStart: !match && hasBothTeams && readyCount >= 2,
      inMatch: Boolean(match),
    };
  }

  function broadcastLobby() {
    nsp.emit('artillery:lobby', buildLobbyState());
  }

  function ensureBotCount(targetTotal) {
    if (match) return;
    const roster = getRoster();
    let botsNeeded = Math.max(0, targetTotal - roster.length);
    while (botsNeeded > 0) {
      const id = `bot-${botCounter++}`;
      const team = pickTeam();
      players[id] = {
        id,
        name: `CPU ${botCounter - 1}`,
        team,
        ready: true,
        isBot: true,
        joinedAt: Date.now() + botsNeeded,
      };
      botsNeeded--;
    }
  }

  function scheduleAutoStart() {
    if (match || autoStartTimer) return;
    const humans = getRoster().filter(player => !player.isBot);
    if (humans.length === 0) return;
    ensureBotCount(4);
    autoStartTimer = setTimeout(() => {
      autoStartTimer = null;
      const lobby = buildLobbyState();
      if (!match && lobby.canStart) startMatch();
    }, 1400);
    broadcastLobby();
  }

  function terrainHeightAt(terrain, x) {
    const clamped = Math.max(0, Math.min(terrain.length - 1, Math.round(x)));
    return terrain[clamped];
  }

  function generateTerrain(seed) {
    const terrain = new Array(WIDTH).fill(0);
    let height = HEIGHT * 0.64 + (seed % 35) - 17;
    let drift = ((seed % 1000) / 1000) - 0.5;

    for (let x = 0; x < WIDTH; x++) {
      drift += (Math.sin((x + seed) * 0.035) * 0.06) + (Math.cos((x + seed) * 0.017) * 0.04);
      drift = Math.max(-1.2, Math.min(1.2, drift * 0.96));
      height += drift;
      height = Math.max(HEIGHT * 0.38, Math.min(HEIGHT * 0.82, height));
      terrain[x] = Math.round(height);
    }

    return terrain;
  }

  function buildTurnOrder(units) {
    const teamA = units.filter(unit => unit.team === 'A');
    const teamB = units.filter(unit => unit.team === 'B');
    const order = [];
    const max = Math.max(teamA.length, teamB.length);

    for (let i = 0; i < max; i++) {
      if (teamA[i]) order.push(teamA[i].id);
      if (teamB[i]) order.push(teamB[i].id);
    }

    return order;
  }

  function getUnitById(id) {
    return match ? match.units.find(unit => unit.id === id) || null : null;
  }

  function getShotAngleDeg(unit) {
    return unit.facing === 1 ? -unit.aimPitchDeg : -180 + unit.aimPitchDeg;
  }

  function snapUnitToTerrain(unit) {
    unit.y = terrainHeightAt(match.terrain, unit.x) - UNIT_RADIUS;
  }

  function carveTerrain(cx, cy, radius) {
    const startX = Math.max(0, Math.floor(cx - radius));
    const endX = Math.min(WIDTH - 1, Math.ceil(cx + radius));

    for (let x = startX; x <= endX; x++) {
      const dx = x - cx;
      const inside = radius * radius - dx * dx;
      if (inside <= 0) continue;
      const depth = Math.sqrt(inside);
      const craterY = Math.round(cy + depth);
      match.terrain[x] = Math.min(HEIGHT - 8, Math.max(match.terrain[x], craterY));
    }
  }

  function settleUnitsFromTerrain() {
    const settleEvents = [];
    for (const unit of match.units) {
      if (!unit.alive) continue;
      const previousY = unit.y;
      const previousHealth = unit.health;
      snapUnitToTerrain(unit);
      const drop = unit.y - previousY;
      let damage = 0;
      if (drop > FALL_DAMAGE_START) {
        damage = Math.round((drop - FALL_DAMAGE_START) * 0.7);
        unit.health = Math.max(0, unit.health - damage);
        if (unit.health <= 0) unit.alive = false;
      }
      if (drop > 6 || damage > 0) {
        settleEvents.push({
          id: unit.id,
          x: unit.x,
          y: unit.y,
          drop: Math.round(drop),
          damage,
          eliminated: !unit.alive && previousHealth > 0,
        });
      }
    }
    return settleEvents;
  }

  function buildMatchState() {
    if (!match) return null;
    return {
      phase: match.phase,
      width: match.width,
      height: match.height,
      turnNumber: match.turnNumber,
      activeUnitId: match.activeUnitId,
      activeTeam: match.activeTeam,
      wind: match.wind,
      turnEndsAt: match.turnEndsAt,
      terrain: match.terrain,
      units: match.units,
      projectile: match.projectile,
      selectedWeapon: match.selectedWeapon,
      winnerTeam: match.winnerTeam || null,
    };
  }

  function emitMatchState() {
    if (!match) return;
    nsp.emit('artillery:match-state', buildMatchState());
  }

  function emitTurnState() {
    if (!match) return;
    nsp.emit('artillery:turn-start', {
      turnNumber: match.turnNumber,
      activeUnitId: match.activeUnitId,
      activeTeam: match.activeTeam,
      wind: match.wind,
      turnEndsAt: match.turnEndsAt,
    });
  }

  function getActiveUnit() {
    if (!match) return null;
    return getUnitById(match.activeUnitId);
  }

  function resetTurnState(unit) {
    unit.turnStartX = unit.x;
    unit.fired = false;
  }

  function scheduleTurnTimeout() {
    if (!match) return;
    turnTimer = setTimeout(() => {
      if (!match) return;
      const activeUnit = getActiveUnit();
      const label = activeUnit ? `${activeUnit.name} ran out of time.` : 'Turn expired.';
      endTurn(label);
    }, TURN_MS);
  }

  function findNearestEnemy(fromUnit) {
    let target = null;
    let bestDist = Infinity;
    for (const unit of match.units) {
      if (!unit.alive || unit.team === fromUnit.team) continue;
      const dist = Math.hypot(unit.x - fromUnit.x, unit.y - fromUnit.y);
      if (dist < bestDist) {
        bestDist = dist;
        target = unit;
      }
    }
    return target;
  }

  function startProjectile(unit) {
    const weapon = WEAPONS[match.selectedWeapon] || WEAPONS.normal;
    const angleRad = getShotAngleDeg(unit) * Math.PI / 180;
    const muzzleX = unit.x + Math.cos(angleRad) * 18;
    const muzzleY = unit.y + Math.sin(angleRad) * 18;
    match.projectile = {
      ownerUnitId: unit.id,
      weaponKey: weapon.key,
      x: muzzleX,
      y: muzzleY,
      vx: Math.cos(angleRad) * unit.shotPower * weapon.powerScale,
      vy: Math.sin(angleRad) * unit.shotPower * weapon.powerScale,
      radius: PROJECTILE_RADIUS,
    };
    unit.fired = true;
    match.phase = 'projectile';
    clearTimers();
    emitMatchState();
  }

  function scheduleBotTurn() {
    if (!match) return;
    const activeUnit = getActiveUnit();
    if (!activeUnit || !activeUnit.isBot || match.phase !== 'turn') return;

    botTurnTimer = setTimeout(() => {
      if (!match || match.activeUnitId !== activeUnit.id || match.phase !== 'turn') return;
      const target = findNearestEnemy(activeUnit);
      if (!target) {
        endTurn(`CPU ${activeUnit.name} passed.`);
        return;
      }

      const dx = target.x - activeUnit.x;
      activeUnit.facing = dx >= 0 ? 1 : -1;
      activeUnit.aimPitchDeg = clamp(28 + Math.min(46, Math.abs(dx) / 11), MIN_PITCH, MAX_PITCH);
      activeUnit.shotPower = clamp(Math.hypot(dx, target.y - activeUnit.y) / 34 + 10, MIN_POWER, MAX_POWER);
      emitMatchState();

      botTurnTimer = setTimeout(() => {
        if (!match || match.activeUnitId !== activeUnit.id || match.phase !== 'turn') return;
        startProjectile(activeUnit);
      }, 1100);
    }, 1400);
  }

  function advanceToNextLiveUnit() {
    if (!match) return null;
    const total = match.turnOrder.length;

    for (let i = 1; i <= total; i++) {
      const index = (match.turnIndex + i) % total;
      const unitId = match.turnOrder[index];
      const unit = getUnitById(unitId);
      if (unit && unit.alive) {
        match.turnIndex = index;
        match.activeUnitId = unit.id;
        match.activeTeam = unit.team;
        return unit;
      }
    }

    return null;
  }

  function checkGameOver() {
    if (!match) return false;
    const livingTeams = new Set(match.units.filter(unit => unit.alive).map(unit => unit.team));
    if (livingTeams.size <= 1) {
      match.phase = 'gameover';
      match.winnerTeam = [...livingTeams][0] || null;
      match.projectile = null;
      clearTimers();
      emitMatchState();
      nsp.emit('artillery:game-over', {
        winnerTeam: match.winnerTeam,
        message: match.winnerTeam ? `TEAM ${match.winnerTeam} WINS.` : 'ROUND ENDED.',
      });
      return true;
    }
    return false;
  }

  function beginTurn(reason) {
    if (!match) return;
    const unit = getActiveUnit();
    if (!unit) return;
    resetTurnState(unit);
    match.phase = 'turn';
    match.selectedWeapon = 'normal';
    match.wind = Number(((Math.random() * 0.8) - 0.4).toFixed(2));
    match.turnEndsAt = Date.now() + TURN_MS;
    emitMatchState();
    nsp.emit('artillery:turn-ended', {
      nextUnitId: unit.id,
      nextTeam: unit.team,
      reason,
    });
    emitTurnState();
    scheduleTurnTimeout();
    scheduleBotTurn();
  }

  function endTurn(reason) {
    if (!match || match.phase === 'gameover') return;
    clearTimers();

    if (checkGameOver()) return;

    const nextUnit = advanceToNextLiveUnit();
    if (!nextUnit) {
      match.phase = 'gameover';
      emitMatchState();
      return;
    }

    match.turnNumber += 1;
    beginTurn(reason);
  }

  function explodeProjectile(x, y) {
    const owner = match.projectile ? getUnitById(match.projectile.ownerUnitId) : null;
    const weapon = WEAPONS[(match.projectile && match.projectile.weaponKey) || match.selectedWeapon] || WEAPONS.normal;
    match.projectile = null;
    carveTerrain(x, y, weapon.craterRadius);
    const hitUnits = [];

    for (const unit of match.units) {
      if (!unit.alive) continue;
      const dist = Math.hypot(unit.x - x, unit.y - y);
      if (dist > weapon.blastRadius) continue;

      const damage = Math.max(8, Math.round(weapon.damage * (1 - dist / weapon.blastRadius)));
      unit.health = Math.max(0, unit.health - damage);
      const push = Math.max(0, weapon.blastRadius - dist) * weapon.knockback;
      const dir = unit.x >= x ? 1 : -1;
      unit.x = clamp(unit.x + dir * push, 30, WIDTH - 30);
      hitUnits.push({
        id: unit.id,
        x: unit.x,
        y: unit.y,
        damage,
        alive: unit.health > 0,
      });
      if (unit.health <= 0) unit.alive = false;
    }

    const settleEvents = settleUnitsFromTerrain();

    nsp.emit('artillery:impact', {
      x,
      y,
      radius: weapon.blastRadius,
      weaponKey: weapon.key,
      hitUnits,
    });
    if (settleEvents.length) {
      nsp.emit('artillery:settle', {
        events: settleEvents,
      });
    }
    emitMatchState();
    const label = owner ? `${owner.name} FIRED ${weapon.label}.` : 'SHOT RESOLVED.';
    endTurn(label);
  }

  function tickProjectile() {
    if (!match || !match.projectile || match.phase !== 'projectile') return;

    const p = match.projectile;
    p.vx += match.wind * WIND_ACCEL;
    p.vy += GRAVITY;
    p.x += p.vx;
    p.y += p.vy;

    if (p.x < 0 || p.x >= WIDTH || p.y >= HEIGHT) {
      explodeProjectile(clamp(p.x, 0, WIDTH), clamp(p.y, 0, HEIGHT));
      return;
    }

    if (p.y >= terrainHeightAt(match.terrain, p.x)) {
      explodeProjectile(p.x, p.y);
      return;
    }

    for (const unit of match.units) {
      if (!unit.alive || unit.id === p.ownerUnitId) continue;
      if (Math.hypot(unit.x - p.x, unit.y - p.y) <= UNIT_RADIUS + PROJECTILE_RADIUS) {
        explodeProjectile(p.x, p.y);
        return;
      }
    }

    emitMatchState();
  }

  function startMatch() {
    const roster = getRoster().filter(player => player.ready);
    if (roster.length < 2) return;

    const seed = Date.now();
    const terrain = generateTerrain(seed);
    const slotsA = roster.filter(player => player.team === 'A');
    const slotsB = roster.filter(player => player.team === 'B');
    const units = [];

    function spawnTeam(teamPlayers, team, xStart, xEnd, color) {
      const gap = (xEnd - xStart) / (teamPlayers.length + 1);
      teamPlayers.forEach((player, index) => {
        const x = Math.round(xStart + gap * (index + 1));
        const groundY = terrainHeightAt(terrain, x);
        units.push({
          id: `unit-${player.id}`,
          playerId: player.id,
          team,
          name: player.name,
          isBot: player.isBot,
          color,
          x,
          y: groundY - UNIT_RADIUS,
          health: 100,
          alive: true,
          facing: team === 'A' ? 1 : -1,
          aimPitchDeg: 45,
          shotPower: 15,
          turnStartX: x,
          fired: false,
        });
      });
    }

    spawnTeam(slotsA, 'A', 70, WIDTH * 0.42, '#5ec8ff');
    spawnTeam(slotsB, 'B', WIDTH * 0.58, WIDTH - 70, '#ff8f6b');

    match = {
      phase: 'turn',
      width: WIDTH,
      height: HEIGHT,
      seed,
      terrain,
      units,
      projectile: null,
      selectedWeapon: 'normal',
      turnOrder: buildTurnOrder(units),
      turnIndex: 0,
      turnNumber: 1,
      activeUnitId: units[0] ? units[0].id : null,
      activeTeam: units[0] ? units[0].team : null,
      wind: 0,
      turnEndsAt: Date.now() + TURN_MS,
      winnerTeam: null,
    };

    beginTurn('CLASSIC MODE — OPENING SHOT.');
    nsp.emit('artillery:match-start', buildMatchState());
    broadcastLobby();
  }

  setInterval(() => {
    tickProjectile();
  }, 1000 / 30);

  nsp.on('connection', (socket) => {
    socket.emit('artillery:init', {
      lobby: buildLobbyState(),
      match: buildMatchState(),
    });

    socket.on('artillery:join', ({ name } = {}) => {
      const safeName = String(name || '').trim().slice(0, 16) || 'Player';
      const existing = players[socket.id];
      const team = existing ? existing.team : pickTeam();

      players[socket.id] = {
        id: socket.id,
        name: safeName,
        team,
        ready: true,
        isBot: false,
        joinedAt: existing ? existing.joinedAt : Date.now(),
      };

      socket.emit('artillery:joined', { selfId: socket.id, player: players[socket.id] });
      broadcastLobby();
      scheduleAutoStart();
    });

    socket.on('artillery:move', ({ dir } = {}) => {
      if (!match || match.phase !== 'turn') return;
      const activeUnit = getActiveUnit();
      if (!activeUnit || activeUnit.playerId !== socket.id || activeUnit.fired) return;
      const stepDir = Math.sign(Number(dir) || 0);
      if (!stepDir) return;
      activeUnit.facing = stepDir > 0 ? 1 : -1;
      const nextX = clamp(activeUnit.x + stepDir * MOVE_STEP, 30, WIDTH - 30);
      const minX = activeUnit.turnStartX - MOVE_MAX_DISTANCE;
      const maxX = activeUnit.turnStartX + MOVE_MAX_DISTANCE;
      activeUnit.x = clamp(nextX, minX, maxX);
      snapUnitToTerrain(activeUnit);
      emitMatchState();
    });

    socket.on('artillery:aim', ({ pitchDelta = 0 } = {}) => {
      if (!match || match.phase !== 'turn') return;
      const activeUnit = getActiveUnit();
      if (!activeUnit || activeUnit.playerId !== socket.id || activeUnit.fired) return;
      activeUnit.aimPitchDeg = clamp(activeUnit.aimPitchDeg + Number(pitchDelta || 0), MIN_PITCH, MAX_PITCH);
      emitMatchState();
    });

    socket.on('artillery:weapon', ({ weapon } = {}) => {
      if (!match || match.phase !== 'turn') return;
      const activeUnit = getActiveUnit();
      if (!activeUnit || activeUnit.playerId !== socket.id || activeUnit.fired) return;
      if (!WEAPONS[weapon]) return;
      match.selectedWeapon = weapon;
      emitMatchState();
    });

    socket.on('artillery:fire', ({ power } = {}) => {
      if (!match || match.phase !== 'turn') return;
      const activeUnit = getActiveUnit();
      if (!activeUnit || activeUnit.playerId !== socket.id || activeUnit.fired) return;
      activeUnit.shotPower = clamp(Number(power || activeUnit.shotPower), MIN_POWER, MAX_POWER);
      startProjectile(activeUnit);
    });

    socket.on('artillery:end-turn', () => {
      if (!match || match.phase !== 'turn') return;
      const activeUnit = getActiveUnit();
      if (!activeUnit || activeUnit.playerId !== socket.id) return;
      endTurn(`${activeUnit.name} PASSED.`);
    });

    socket.on('artillery:ping', () => {
      socket.emit('artillery:pong');
    });

    socket.on('disconnect', () => {
      if (!players[socket.id]) return;
      delete players[socket.id];
      if (!match) broadcastLobby();
    });
  });
}

module.exports = { registerArtilleryNamespace };
