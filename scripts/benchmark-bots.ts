import { createGameState } from '../packages/game-engine/src/index.ts'
import {
  buildBotKnowledge,
  chooseBotStart,
  findBotRoute,
} from '../apps/server/src/botMovement.ts'
const settings = {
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
  terrainVisibilityRange: 4,
  costVisibilityRange: 2,
  dragonCount: 0,
} as const
const game = createGameState('BENCH', settings, [
  { id: 'bot', name: 'Bot' },
  { id: 'other', name: 'Other' },
])
function timed<T>(name: string, run: () => T): T {
  const t = performance.now()
  const result = run()
  console.log(name, Math.round(performance.now() - t), 'ms')
  return result
}
console.log('tiles', game.map.tiles.length)
let knowledge = timed('knowledge/start', () => buildBotKnowledge(game, 'bot'))
const start = timed('choose/start', () =>
  chooseBotStart(knowledge, knowledge.players[0]!),
)
console.log('start', start)
game.status = 'ACTIVE'
game.players[0]!.position = start!
game.players[1]!.position = game.map.startHexIds![1]!
knowledge = timed('knowledge/move', () => buildBotKnowledge(game, 'bot'))
const route = timed('route/move', () =>
  findBotRoute(knowledge, knowledge.players[0]!),
)
console.log('route', route.length, route[0]?.id)
