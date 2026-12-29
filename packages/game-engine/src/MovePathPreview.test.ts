import { describe, expect, it } from 'vitest'
import type { GameState, HexTile, PlayerState } from '../../shared/src/index.js'
import {
  getMovePathPreview,
  createMovePathPaymentPlan,
  getReachableMovePaths,
  movePlayer,
} from './GameEngine.js'

const tile = (
  id: string,
  q: number,
  terrain: HexTile['terrain'],
  difficulty: number,
): HexTile => ({ id, q, r: 0, terrain, difficulty, isBlocked: false })
const makeGame = (): GameState => ({
  id: 'preview',
  roomCode: 'TESTS',
  status: 'ACTIVE',
  seed: 'PREVIEW',
  map: {
    tiles: [
      tile('a', 0, 'JUNGLE', 1),
      tile('b', 1, 'WATER', 2),
      tile('c', 2, 'DESERT', 1),
    ],
    startHexId: 'a',
    goalHexId: 'c',
    stats: {
      shortestPathLength: 0,
      routeCount: 0,
      junglePercent: 0,
      waterPercent: 0,
      desertPercent: 0,
      mountainPercent: 0,
      difficultyScore: 0,
    },
  },
  settings: {
    seed: 'PREVIEW',
    mapSize: 'SMALL',
    difficulty: 'NORMAL',
    routeCount: 1,
    jungleDensity: 0.4,
    waterDensity: 0.2,
    mountainDensity: 0.1,
    specialTileDensity: 0.05,
    chokepointCount: 1,
    allowSharedTiles: false,
    petalCount: 3,
    campCountMinPerPetal: 1,
    campCountMaxPerPetal: 1,
    fogMode: 'NONE',
  },
  market: [],
  marketDrawPile: [],
  marketCycle: 0,
  currentPlayerId: 'p',
  turnNumber: 1,
  roundPlayedCards: [],
  players: [
    {
      id: 'p',
      name: 'Test',
      position: 'a',
      availableMovement: { GREEN: 10, BLUE: 10, YELLOW: 10, WILD: 0 },
      availableGold: 0,
      hand: [],
      drawPile: [],
      discardPile: [],
      removedCards: [],
      playedCards: [],
      isReady: true,
      connected: true,
    },
  ],
})

const spent = (before: PlayerState, after: PlayerState): number =>
  Object.values(before.availableMovement).reduce(
    (sum, amount) => sum + amount,
    0,
  ) -
  Object.values(after.availableMovement).reduce(
    (sum, amount) => sum + amount,
    0,
  )

describe('proposed movement path', () => {
  it('sums the cost and colors of the exact route without mutating game state', () => {
    const game = makeGame()
    const before = structuredClone(game)
    const path = getReachableMovePaths(game, 'p').get('c')!
    const preview = getMovePathPreview(game, 'p', path)!
    expect(preview.hexIds).toEqual(['b', 'c'])
    expect(preview.totalCost).toBe(6)
    expect(preview.requirements).toEqual([
      { type: 'GREEN', amount: 1 },
      { type: 'BLUE', amount: 4 },
      { type: 'YELLOW', amount: 1 },
    ])
    expect(game).toEqual(before)
    path.forEach((id) => movePlayer(game, 'p', id))
    expect(spent(before.players[0]!, game.players[0]!)).toBe(preview.totalCost)
  })

  it('consumes guidance on the first adjacent step and includes movement curses', () => {
    const game = makeGame()
    game.players[0]!.guidedMoveAvailable = true
    game.players[0]!.extraMoveCostPending = true
    const before = structuredClone(game)
    const preview = getMovePathPreview(game, 'p', ['b', 'c'])!
    expect(preview.totalCost).toBe(6)
    expect(preview.requirements).toContainEqual({ type: 'ANY', amount: 3 })
    preview.hexIds.forEach((id) => movePlayer(game, 'p', id))
    expect(spent(before.players[0]!, game.players[0]!)).toBe(preview.totalCost)
  })

  it('includes dragon penalties on every affected step', () => {
    const game = makeGame()
    game.map.tiles.push({ ...tile('dragon', 1, 'JUNGLE', 1), r: 2 })
    game.dragons = [{ id: 'dragon', position: 'dragon', homePetalId: 0 }]
    const before = structuredClone(game)
    const preview = getMovePathPreview(game, 'p', ['b', 'c'])!
    expect(preview.totalCost).toBe(10)
    expect(preview.requirements).toContainEqual({ type: 'ANY', amount: 4 })
    preview.hexIds.forEach((id) => movePlayer(game, 'p', id))
    expect(spent(before.players[0]!, game.players[0]!)).toBe(preview.totalCost)
  })

  it('prices a shortcut once and refuses a second jump', () => {
    const game = makeGame()
    game.map.tiles = [
      tile('a', 0, 'JUNGLE', 1),
      tile('wall', 1, 'MOUNTAIN', 1),
      tile('b', 2, 'WATER', 2),
      tile('c', 3, 'DESERT', 1),
      tile('wall2', 4, 'MOUNTAIN', 1),
      tile('d', 5, 'JUNGLE', 1),
    ]
    game.players[0]!.shortcutMoveAvailable = true
    const preview = getMovePathPreview(game, 'p', ['b', 'c'])!
    expect(preview.totalCost).toBe(5)
    expect(getMovePathPreview(game, 'p', ['b', 'c', 'd'])).toBeUndefined()
  })

  it('stops the proposed route and cost at an unclaimed rune circle', () => {
    const game = makeGame()
    game.map.tiles[1]!.terrain = 'CAMP'
    const preview = getMovePathPreview(game, 'p', ['b', 'c'])!
    expect(preview.hexIds).toEqual(['b'])
    expect(preview.totalCost).toBe(3)
    expect(preview.campStopHexId).toBe('b')
    game.players[0]!.claimedCampIds = ['b']
    expect(getMovePathPreview(game, 'p', ['b', 'c'])!.hexIds).toEqual([
      'b',
      'c',
    ])
  })

  it('does not disclose costs hidden by a curse', () => {
    const game = makeGame()
    game.players[0]!.fogCostsHidden = true
    const preview = getMovePathPreview(game, 'p', ['b', 'c'])!
    expect(preview.hexIds).toEqual(['b', 'c'])
    expect(preview.totalCost).toBeUndefined()
    expect(preview.requirements).toEqual([])
  })

  it('revalidates affordability, blockers, occupancy and turn before approval', () => {
    const game = makeGame()
    expect(getMovePathPreview(game, 'p', ['b'])).toBeDefined()
    game.players[0]!.availableMovement = {
      GREEN: 0,
      BLUE: 0,
      YELLOW: 0,
      WILD: 0,
    }
    expect(getMovePathPreview(game, 'p', ['b'])).toBeUndefined()
    game.players[0]!.availableMovement.WILD = 10
    game.map.tiles[1]!.isBlocked = true
    expect(getMovePathPreview(game, 'p', ['b'])).toBeUndefined()
    game.map.tiles[1]!.isBlocked = false
    game.players.push({ ...game.players[0]!, id: 'other', position: 'b' })
    expect(getMovePathPreview(game, 'p', ['b'])).toBeUndefined()
    game.settings.allowSharedTiles = true
    expect(getMovePathPreview(game, 'p', ['b'])).toBeDefined()
    game.currentPlayerId = 'other'
    expect(getMovePathPreview(game, 'p', ['b'])).toBeUndefined()
  })
})

const anyRoute = (): GameState => {
  const game = makeGame()
  game.map.tiles = [
    tile('a', 0, 'RUBBLE', 1),
    tile('b', 1, 'RUBBLE', 1),
    tile('c', 2, 'WATER', 3),
  ]
  game.players[0]!.availableMovement = { GREEN: 2, BLUE: 3, YELLOW: 0, WILD: 0 }
  return game
}

describe('one payment for the complete route', () => {
  it('reserves colors required by later steps and excludes them from ANY choices', () => {
    const game = anyRoute()
    const before = structuredClone(game)
    expect(getReachableMovePaths(game, 'p').get('c')).toEqual(['b', 'c'])
    const preview = getMovePathPreview(game, 'p', ['b', 'c'])!
    expect(preview.totalCost).toBe(5)
    expect(preview.payment).toEqual({
      reserved: { GREEN: 0, BLUE: 3, YELLOW: 0, WILD: 0 },
      availableForAny: { GREEN: 2, BLUE: 0, YELLOW: 0, WILD: 0 },
      anyAmount: 2,
    })
    expect(
      createMovePathPaymentPlan(game, 'p', ['b', 'c'], {
        GREEN: 0,
        BLUE: 2,
        YELLOW: 0,
        WILD: 0,
      }),
    ).toBeUndefined()
    const plan = createMovePathPaymentPlan(game, 'p', ['b', 'c'], {
      GREEN: 2,
      BLUE: 0,
      YELLOW: 0,
      WILD: 0,
    })!
    expect(game).toEqual(before)
    expect(plan.steps.map((step) => step.anyMovementSpent.GREEN)).toEqual([
      1, 1,
    ])
    plan.steps.forEach((step) =>
      movePlayer(game, 'p', step.hexId, step.anyMovementSpent),
    )
    expect(game.players[0]!.availableMovement).toEqual({
      GREEN: 0,
      BLUE: 0,
      YELLOW: 0,
      WILD: 0,
    })
    expect(plan.spent).toEqual({ GREEN: 2, BLUE: 3, YELLOW: 0, WILD: 0 })
  })

  it('reserves universal points needed to replace missing mandatory colors', () => {
    const game = anyRoute()
    game.players[0]!.availableMovement = {
      GREEN: 2,
      BLUE: 1,
      YELLOW: 0,
      WILD: 2,
    }
    const preview = getMovePathPreview(game, 'p', ['b', 'c'])!
    expect(preview.payment!.reserved.WILD).toBe(2)
    expect(preview.payment!.availableForAny.WILD).toBe(0)
    expect(
      createMovePathPaymentPlan(game, 'p', ['b', 'c'], {
        GREEN: 0,
        BLUE: 0,
        YELLOW: 0,
        WILD: 2,
      }),
    ).toBeUndefined()
    const plan = createMovePathPaymentPlan(game, 'p', ['b', 'c'])!
    plan.steps.forEach((step) =>
      movePlayer(game, 'p', step.hexId, step.anyMovementSpent),
    )
    expect(game.players[0]!.position).toBe('c')
    expect(plan.spent).toEqual({ GREEN: 2, BLUE: 1, YELLOW: 0, WILD: 2 })
  })

  it('splits a mixed selection between steps without additional choices', () => {
    const game = anyRoute()
    game.players[0]!.availableMovement = {
      GREEN: 1,
      BLUE: 3,
      YELLOW: 1,
      WILD: 1,
    }
    const plan = createMovePathPaymentPlan(game, 'p', ['b', 'c'], {
      GREEN: 1,
      BLUE: 0,
      YELLOW: 1,
      WILD: 0,
    })!
    expect(plan.steps[0]!.anyMovementSpent.GREEN).toBe(1)
    expect(plan.steps[1]!.anyMovementSpent.YELLOW).toBe(1)
    plan.steps.forEach((step) =>
      movePlayer(game, 'p', step.hexId, step.anyMovementSpent),
    )
    expect(game.players[0]!.availableMovement.WILD).toBe(1)
    expect(game.players[0]!.position).toBe('c')
  })

  it('uses only surplus resources in automatic payment under hidden costs', () => {
    const game = anyRoute()
    game.players[0]!.fogCostsHidden = true
    expect(getMovePathPreview(game, 'p', ['b', 'c'])!.payment).toBeUndefined()
    const plan = createMovePathPaymentPlan(game, 'p', ['b', 'c'])!
    plan.steps.forEach((step) =>
      movePlayer(game, 'p', step.hexId, step.anyMovementSpent),
    )
    expect(game.players[0]!.position).toBe('c')
  })

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 3])(
    'rejects invalid selected amounts: %s',
    (amount) => {
      const game = anyRoute()
      expect(
        createMovePathPaymentPlan(game, 'p', ['b', 'c'], {
          GREEN: amount,
          BLUE: 0,
          YELLOW: 0,
          WILD: 0,
        }),
      ).toBeUndefined()
    },
  )

  it('does not reserve resources beyond a rune reward stop', () => {
    const game = anyRoute()
    game.map.tiles[1]!.terrain = 'CAMP'
    const preview = getMovePathPreview(game, 'p', ['b', 'c'])!
    expect(preview.hexIds).toEqual(['b'])
    expect(preview.payment!.reserved.BLUE).toBe(0)
    const plan = createMovePathPaymentPlan(game, 'p', ['b', 'c'], {
      GREEN: 0,
      BLUE: preview.payment!.anyAmount,
      YELLOW: 0,
      WILD: 0,
    })!
    expect(plan.steps).toHaveLength(1)
  })
})

it('executes accepted mixed-color allocations across small resource pools', () => {
  let accepted = 0
  for (let green = 0; green <= 2; green += 1) {
    for (let blue = 0; blue <= 3; blue += 1) {
      for (let wild = 0; wild <= 2; wild += 1) {
        for (let yellow = 0; yellow <= 1; yellow += 1) {
          for (let g = 0; g <= 2; g += 1) {
            for (let b = 0; b <= 2 - g; b += 1) {
              for (let w = 0; w <= 2 - g - b; w += 1) {
                const game = anyRoute()
                game.players[0]!.availableMovement = {
                  GREEN: green,
                  BLUE: blue,
                  YELLOW: yellow,
                  WILD: wild,
                }
                const before = structuredClone(game.players[0]!)
                const plan = createMovePathPaymentPlan(game, 'p', ['b', 'c'], {
                  GREEN: g,
                  BLUE: b,
                  YELLOW: 2 - g - b - w,
                  WILD: w,
                })
                if (!plan) continue
                accepted += 1
                plan.steps.forEach((step) =>
                  movePlayer(game, 'p', step.hexId, step.anyMovementSpent),
                )
                expect(game.players[0]!.position).toBe('c')
                expect(spent(before, game.players[0]!)).toBe(5)
                expect(
                  Object.values(game.players[0]!.availableMovement).every(
                    (amount) => amount >= 0,
                  ),
                ).toBe(true)
              }
            }
          }
        }
      }
    }
  }
  expect(accepted).toBeGreaterThan(30)
})
