import {
  createGameState,
  serializePublicGameState,
  getReachableMovePaths,
  getRouteCostsToGoal,
} from '../packages/game-engine/src/index.ts'
const settings = {
  seed: 'JUNGLE-92841',
  mapSize: 'MEDIUM',
  segmentEdgeLength: 9,
  difficulty: 'NORMAL',
  routeCount: 1,
  jungleDensity: 0.4,
  waterDensity: 0.2,
  mountainDensity: 0.15,
  specialTileDensity: 0.05,
  chokepointCount: 2,
  allowSharedTiles: false,
  petalCount: 12,
  campCountMinPerPetal: 1,
  campCountMaxPerPetal: 1,
  fogMode: 'NONE',
} as const
const game = createGameState(
  'BENCH',
  settings,
  Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, name: `Player ${i}` })),
)
game.status = 'ACTIVE'
game.currentPlayerId = 'p0'
game.players.forEach((p, i) => (p.position = game.map.startHexIds![i]!))
for (const movement of [
  { GREEN: 4, BLUE: 0, YELLOW: 0, WILD: 0 },
  { GREEN: 4, BLUE: 4, YELLOW: 4, WILD: 4 },
]) {
  game.players[0]!.availableMovement = movement
  let t = performance.now()
  const visible = serializePublicGameState(game, 'p0')
  console.log('serialize', Math.round(performance.now() - t))
  t = performance.now()
  const paths = getReachableMovePaths(visible, 'p0')
  console.log(
    movement,
    'paths',
    paths.size,
    'ms',
    Math.round(performance.now() - t),
  )
}

const startedAt = performance.now()
const routeCosts = getRouteCostsToGoal(game)
const snapshots = game.players.map((player) =>
  serializePublicGameState(game, player.id, { routeCosts }),
)
console.log(
  'all client snapshots (shared rankings)',
  Math.round(performance.now() - startedAt),
  'ms',
  'players',
  snapshots.length,
)
