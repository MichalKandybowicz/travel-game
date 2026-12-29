import {
  createGameState,
  getReachableMovePaths,
  serializePublicGameState,
} from '../packages/game-engine/src/index.ts'
const pool = Number(process.argv[2] ?? 4)
const dragonCount = Number(process.argv[3] ?? 0)
if (
  !Number.isInteger(pool) ||
  pool < 0 ||
  pool > 16 ||
  !Number.isInteger(dragonCount) ||
  dragonCount < 0 ||
  dragonCount > 3
) {
  throw new Error(
    'Usage: npx tsx scripts/benchmark-reachability.ts <points per color: 0–16> <dragons: 0–3>',
  )
}
const game = createGameState(
  'AUDIT',
  {
    seed: 'JUNGLE-92841',
    mapSize: 'MEDIUM',
    mapShape: 'RANDOM',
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
    dragonCount,
  },
  [{ id: 'p0', name: 'Audit' }],
)
game.status = 'ACTIVE'
game.currentPlayerId = 'p0'
game.players[0]!.position = game.map.startHexIds![0]!
game.players[0]!.availableMovement = {
  GREEN: pool,
  BLUE: pool,
  YELLOW: pool,
  WILD: pool,
}
let t = performance.now()
const packet = serializePublicGameState(game, 'p0')
let bytes = Buffer.byteLength(JSON.stringify(packet))
console.log(
  'payload',
  bytes,
  'tiles',
  game.map.tiles.length,
  'serialize-ms',
  Math.round(performance.now() - t),
)
t = performance.now()
structuredClone(game)
console.log('clone-ms', Math.round(performance.now() - t))
t = performance.now()
const paths = getReachableMovePaths(packet, 'p0')
console.log(
  'pool',
  pool,
  'paths',
  paths.size,
  'reach-ms',
  Math.round(performance.now() - t),
  'heap-MB',
  Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
)
