import { expect, it } from 'vitest'
import {
  createGameState,
  getRouteCostsToGoal,
  serializePublicGameState,
} from '../../../packages/game-engine/src/index.js'
import type { MapSettings } from '../../../packages/shared/src/index.js'
import {
  buildBotKnowledge,
  chooseBotStart,
  findBotRoute,
} from './botMovement.js'

const settings: MapSettings = {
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
}

it('preserves the start and route of the large-board reference scenario', () => {
  const game = createGameState('BENCH', settings, [
    { id: 'bot', name: 'Bot' },
    { id: 'other', name: 'Other' },
  ])
  expect(game.map.tiles).toHaveLength(2604)
  let knowledge = buildBotKnowledge(game, 'bot')
  const start = chooseBotStart(knowledge, knowledge.players[0]!)
  // Recorded with the original planner before the indexing optimization.
  expect(start).toBe('hex_-2_8')
  game.status = 'ACTIVE'
  game.players[0]!.position = start!
  game.players[1]!.position = game.map.startHexIds![1]!
  knowledge = buildBotKnowledge(game, 'bot')
  const route = findBotRoute(knowledge, knowledge.players[0]!)
  expect(route).toHaveLength(179)
  expect(route[0]?.id).toBe('hex_-1_7')
  expect(game.map.goalHexIds ?? [game.map.goalHexId]).toContain(
    route.at(-1)?.id,
  )
  expect(route[0]).toBe(
    knowledge.map.tiles.find((tile) => tile.id === route[0]!.id),
  )
  expect(
    game.map.tiles.every((tile) => tile.isTerrainInterior === undefined),
  ).toBe(true)
}, 15_000)

it('omits unused route rankings for bots while retaining client rankings by default', () => {
  const game = createGameState(
    'RANKS',
    { ...settings, petalCount: 3, segmentEdgeLength: 5 },
    [{ id: 'bot', name: 'Bot' }],
  )
  game.players[0]!.position = game.map.startHexIds![0]!
  game.status = 'ACTIVE'
  const publicState = serializePublicGameState(game, 'bot')
  expect(publicState.players[0]!.remainingRouteCost).toBeGreaterThan(0)
  expect(Number.isFinite(publicState.players[0]!.remainingRouteCost)).toBe(true)
  expect(
    buildBotKnowledge(game, 'bot').players[0]!.remainingRouteCost,
  ).toBeUndefined()
})

it('shares ranking calculations across viewers without changing public snapshots', () => {
  const game = createGameState(
    'RANKS',
    { ...settings, petalCount: 3, segmentEdgeLength: 5 },
    [
      { id: 'one', name: 'One' },
      { id: 'two', name: 'Two' },
    ],
  )
  game.players.forEach((player, index) => {
    player.position = game.map.startHexIds![index]!
  })
  game.status = 'ACTIVE'
  const routeCosts = getRouteCostsToGoal(game)
  for (const player of game.players) {
    expect(serializePublicGameState(game, player.id, { routeCosts })).toEqual(
      serializePublicGameState(game, player.id),
    )
  }
})
