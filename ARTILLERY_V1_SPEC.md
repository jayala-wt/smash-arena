# Skyfall Tactics V1 Spec

## Goal

Build a side-view multiplayer artillery game inspired by Worms and Gunbound with a strict turn-based ruleset first. The v1 target is a deterministic, server-authoritative combat loop that proves terrain, ballistics, wind, explosions, and turn sequencing before any faster variant is attempted.

## Product Position

- `Smash Arena` remains the real-time arcade lane.
- `Skyfall Tactics` is the tactical lane.
- Both games share the same app root and multiplayer stack, but each gets its own gameplay client and server flow.

## V1 Principles

- Server-authoritative simulation.
- Deterministic turn resolution wherever practical.
- One weapon first.
- Destructible terrain is core, not optional.
- Turn-based mode is the debugging and balancing baseline.
- Fast mode is a later ruleset layered on the same engine.

## V1 Match Loop

1. Players join a room and are assigned to Team A or Team B.
2. Match starts when enough players are present.
3. Procedural terrain is generated from a deterministic seed.
4. Units spawn on valid terrain anchors.
5. Wind is rolled for the round or turn.
6. Active unit gets control during its turn.
7. Player can move within a short move budget.
8. Player aims by angle and shot power.
9. Player fires a bazooka shot.
10. Server simulates projectile flight.
11. Projectile collides with terrain or unit.
12. Explosion deforms terrain and applies damage/knockback.
13. Falling resolves until all units settle.
14. Deaths and ring-outs are processed.
15. Turn passes to the next live unit.
16. Match ends when one team has no surviving units.

## V1 Features

### In Scope

- 2 teams
- 2-8 players total
- 1 controllable unit per player
- side-view terrain map
- destructible terrain
- bazooka weapon
- angle + power aiming
- wind affecting projectile travel
- explosion damage
- knockback
- fall damage
- turn timer
- short move budget per turn
- team win condition
- spectator-safe state sync for connected clients

### Out of Scope

- inventory system
- multiple weapons
- rope / jetpack / teleport
- water simulation
- AI bots
- ranked progression
- cooldown-based fast mode
- map editor

## Technical Architecture

## Shared Stack

- Node.js
- Express static hosting
- Socket.io real-time transport
- HTML/CSS/Canvas client

## Separation

Do not force the artillery game into the existing Smash Arena state model.

Recommended layout:

- `server.js`
  - keeps Express app and route hosting
  - mounts game namespaces or mode-specific handlers
- `public/index.html`
  - arcade hub
- `public/smash.html`
  - current Smash Arena client
- `public/artillery.html`
  - artillery client shell and eventually live client
- `game-modes/smash.js`
  - optional later extraction of current smash server logic
- `game-modes/artillery.js`
  - artillery match state, turns, weapons, terrain, physics

For the first artillery implementation, it is acceptable to keep one Node process and add a separate Socket.io namespace such as `/artillery`.

## Server Model

The server owns:

- lobby membership
- team assignment
- unit spawn positions
- active turn state
- terrain state
- projectile simulation
- collision detection
- damage and knockback
- fall resolution
- match winner

The client owns:

- local aim preview
- local input capture
- interpolation for cosmetic movement
- HUD and banners
- camera framing
- non-authoritative prediction only where clearly safe

## Core State Shapes

### Match

```js
{
  id,
  phase, // lobby | countdown | turn | projectile | settle | gameover
  seed,
  width,
  height,
  turnNumber,
  activeUnitId,
  activeTeam,
  wind,
  terrain,
  units,
  projectile,
  winnerTeam
}
```

### Unit

```js
{
  id,
  playerId,
  team,
  x,
  y,
  vx,
  vy,
  health,
  alive,
  facing, // -1 | 1
  aimAngleDeg,
  moveBudget,
  hasFired
}
```

### Projectile

```js
{
  id,
  weaponType, // bazooka
  ownerUnitId,
  x,
  y,
  vx,
  vy,
  radius,
  blastRadius,
  damage,
  active
}
```

## Terrain Representation

Use a destructible bitmap or column-based terrain representation first, not arbitrary polygons.

Recommended v1 choice:

- 1-bit solid/empty terrain mask at fixed resolution
- render as filled terrain on canvas
- collision samples query the mask
- explosions carve circles from the mask

Why:

- easy to mutate
- easy to test
- deterministic enough for server ownership
- simpler than polygon splitting

Possible shape:

```js
{
  width,
  height,
  solid: Uint8Array
}
```

Alternative acceptable compromise:

- heightmap plus caves only if you want a narrower terrain model

But full mask is more flexible and closer to Worms-like destruction.

## Physics Rules

## Units

- Units stand on terrain.
- Units may walk only during their turn.
- Walking consumes a move budget.
- Units fall when terrain beneath them is removed.
- Fall damage starts after a threshold distance.

## Projectile

- Bazooka uses initial velocity from angle and power.
- Gravity applies every simulation step.
- Wind applies horizontal acceleration every simulation step.
- Projectile explodes on terrain or unit collision.
- Projectile lifetime has a hard cap to avoid infinite flight.

## Explosion

- Carve terrain in a circle.
- Damage units by distance from center.
- Apply knockback from center outward.
- Trigger post-blast settle phase until units stop moving.

## Turn Rules

- One active unit at a time.
- Turn timer: 20-30 seconds.
- Unit may move and fire once.
- Turn ends immediately after projectile and settle resolution complete.
- If timer expires, force end turn or auto-fire weak shot later if needed.

Recommended v1:

- 25 second turn timer
- 90 px move budget
- exactly one shot per turn

## Networking Model

Use a dedicated namespace or room event prefix for artillery.

Recommended namespace:

- `/artillery`

## Client → Server Events

- `artillery:join`
  - `{ name }`
- `artillery:ready`
  - `{}`
- `artillery:move`
  - `{ dir }`
- `artillery:aim`
  - `{ angleDeg, power }`
- `artillery:fire`
  - `{ angleDeg, power }`
- `artillery:end-turn`
  - `{}`
- `artillery:ping`
  - `{}`

## Server → Client Events

- `artillery:init`
  - full match snapshot
- `artillery:lobby`
  - player list, teams, ready state
- `artillery:match-start`
  - seed, terrain, units
- `artillery:turn-start`
  - active unit, timer, wind
- `artillery:unit-updated`
  - unit state delta
- `artillery:projectile-spawned`
  - projectile snapshot
- `artillery:projectile-step`
  - optional streamed projectile positions
- `artillery:impact`
  - impact point, blast radius
- `artillery:terrain-patch`
  - changed region or crater description
- `artillery:damage`
  - unit damage results
- `artillery:unit-died`
  - unit id
- `artillery:settle-complete`
  - state after falling/knockback resolves
- `artillery:turn-end`
  - next unit info
- `artillery:game-over`
  - winning team
- `artillery:pong`
  - latency check

## Client UX

### Lobby

- game title
- join name
- team display
- ready state
- start condition banner

### In Match

- side-view camera locked to full arena for v1
- wind indicator
- angle readout
- power meter
- active player banner
- turn timer
- health labels above units
- match result overlay

### Visual Simplicity

Do not overcomplicate the first client.

V1 art direction:

- clean silhouette terrain
- bright team colors
- obvious projectile trail
- readable crater deformation
- simple explosion FX

## Reuse From Smash Arena

- static hosting from the same Express server
- Socket.io transport
- join screen pattern
- lightweight HUD/banner pattern
- ping check pattern
- root arcade hub

## Do Not Reuse Directly

- wave system
- mob AI
- continuous 60 FPS bullet spam model
- top-down movement/collision model
- current state object shapes for bullets and mobs

## Milestones

### Milestone 1

- artillery client shell
- dedicated namespace
- lobby join
- teams and ready state

### Milestone 2

- terrain generation
- unit spawn and rendering
- aim and turn ownership

### Milestone 3

- bazooka projectile
- gravity and wind
- collision and explosions

### Milestone 4

- terrain destruction
- falling
- damage and deaths
- win condition

### Milestone 5

- polish HUD
- reconnect-safe snapshots
- balancing pass

## Fast Mode Follow-On

Do not build this yet, but design so it is possible later.

Fast mode can evolve from the same engine by changing:

- turn ownership to action windows or charge-based actions
- weapon availability to cooldowns
- simultaneous projectile allowance
- shorter recovery and resolution pacing

If the engine is server-authoritative and terrain/projectile logic is isolated cleanly, fast mode becomes a ruleset problem rather than a rewrite.

## Recommended Next Implementation Step

Build the artillery namespace and lobby flow first, before terrain physics. That gives us a stable integration path inside the existing app while keeping the hard simulation work isolated to a new module.
