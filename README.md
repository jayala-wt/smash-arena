# Smash Arena

Real-time multiplayer browser arena game built with Node.js, Socket.io, and HTML5 Canvas. Up to 12 players fight through a procedurally connected 24-room diamond map, clearing waves of enemies and defeating a multi-phase boss.

**Live demo:** [game.wanatux.net](https://game.wanatux.net)

---

## Features

### Multiplayer
- Up to 12 concurrent players, no auth required
- Real-time position sync via Socket.io with client-side prediction (no rubber-banding over latency)
- Shared room state — all players see the same wave, mobs, bullets, and doors
- Dead players revive on room transition at half HP

### Map
- 24-room diamond grid (6 rows, randomized DFS spanning tree + ~30% bonus connections)
- 8 distinct room interior layouts with wall configurations
- Multi-directional doors (N/S/E/W) with locked/open states; door corridors auto-cleared of blocking walls
- Minimap with visited/cleared/shop/boss room states and corridor connections
- 3 shop rooms per run, placed with no two adjacent (guaranteed spread)

### Combat
- Twin-stick controls: WASD move, IJKL aim + autofire, 8 directions
- 3 mob types: Runner (fast/fragile/diamond), Standard (balanced/square), Brute (slow/tanky/hexagon)
- Mob AI with angular wall-hug steering — rotates movement direction when not making progress toward target, decays back to direct chase when clear
- O(n²) mob separation pass (throttled to every 3 ticks for performance)
- Combo multiplier (2.5s window), floating kill text, wave-clear bonus scoring
- Live kill leaderboard rendered on-canvas, sorted in real time

### Boss Fight
- **The Warden** — 3-phase boss in the top-tier rooms (2000 HP)
  - Phase 1: 8-way radial shot, slow chase
  - Phase 2: 12-way shot, faster
  - Phase 3: 16-way spiral, spawns runner minions, purple visual
- Mini-bosses guaranteed in rows 3+ (3× HP, gold pulsing ring, ELITE label)

### Progression
- Power-ups: SPD / RFR / +HP — drop from mobs, 8s floor timer
- Shop rooms: 4 upgrades (Damage, Fire Rate, Max HP, Bullet Speed), bought with in-game coins
- Coins scatter on wave clear, carry across rooms

### Audio (Web Audio API — no assets)
- Synthesized SFX: shoot, mob death, player hit/death, coin, power-up, wave fanfare, boss impact
- Background music: Am → F → C → G loop (85 BPM), triangle-wave pads + walking bass + arpeggio + soft drums
- Boss music: dark A-minor synth theme, starts after entrance sting, cuts on boss death
- All audio synthesized in-browser via Web Audio API — zero external files

---

## Stack

| Layer | Technology |
|-------|-----------|
| Server | Node.js + Express |
| Real-time | Socket.io 4 |
| Rendering | HTML5 Canvas 2D |
| Audio | Web Audio API (synthesized) |
| Deployment | systemd service + Cloudflare Tunnel |

---

## Running locally

```bash
npm install
npm start
# → http://localhost:3099
```

---

## Architecture notes

**Client-side prediction** — the local player's position is updated immediately on keypress and sent to the server. The `player-moved` broadcast is applied only to other players, not self, eliminating rubber-banding over high-latency connections (e.g. Cloudflare proxied WebSocket).

**Mob pathfinding** — mobs use angular wall-hug steering: each tick, the dot product of actual movement vs direction-to-player is computed. If progress < 0.05 px/tick, the mob's aim angle rotates ~8° until a clear path is found, then smoothly decays back to direct chase. No teleporting, no 60-tick stuck detection.

**Procedural map** — randomized DFS builds a spanning tree guaranteeing all rooms are reachable, then ~30% of remaining edges are added as shortcuts to create loops and alternate paths.
