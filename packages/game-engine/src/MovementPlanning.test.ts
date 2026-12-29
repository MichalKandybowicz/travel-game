import { describe, expect, it } from 'vitest'
import type { GameState, HexTile, PlayerState } from '../../shared/src/index.js'
import { createHexGrid, getNeighbors } from '../../map-generator/src/index.js'
import {
  getMoveRequirements,
  getRouteCostsToGoal,
  isTerrainInterior,
  prepareMovementTiles,
  routeCostToGoal,
} from './GameEngine.js'

describe('indexed movement planning', () => {
  it('preserves terrain discounts and edge costs across terrain boundaries', () => {
    const terrains: HexTile['terrain'][] = [
      'JUNGLE',
      'WATER',
      'DESERT',
      'RUBBLE',
      'MOUNTAIN',
      'UNKNOWN',
    ]
    const tiles = createHexGrid(4).map((tile, index) => ({
      ...tile,
      terrain: terrains[Math.floor(index / 8) % terrains.length]!,
      difficulty: (index % 4) + 1,
      isBlocked: index % 13 === 0,
    }))
    const before = structuredClone(tiles)
    const prepared = prepareMovementTiles(tiles)
    const byId = new Map(prepared.map((tile) => [tile.id, tile]))
    for (const tile of tiles) {
      expect(byId.get(tile.id)!.isTerrainInterior).toBe(
        isTerrainInterior(tile, tiles),
      )
      for (const neighbor of getNeighbors(tiles, tile)) {
        expect(
          getMoveRequirements(byId.get(tile.id)!, byId.get(neighbor.id)!),
        ).toEqual(getMoveRequirements(tile, neighbor, tiles))
      }
    }
    expect(tiles).toEqual(before)
  })

  it('respects supplied visibility information and recalculates after terrain changes', () => {
    const tiles: HexTile[] = createHexGrid(1).map((tile) => ({
      ...tile,
      terrain: 'JUNGLE' as const,
    }))
    const center = tiles.find((tile) => tile.q === 0 && tile.r === 0)!
    expect(
      prepareMovementTiles(tiles).find((tile) => tile.id === center.id)!
        .isTerrainInterior,
    ).toBe(true)
    tiles[0]!.terrain = 'WATER'
    expect(
      prepareMovementTiles(tiles).find((tile) => tile.id === center.id)!
        .isTerrainInterior,
    ).toBe(false)
    const visible: HexTile[] = [
      { ...center, isTerrainInterior: true },
      { ...tiles[0]!, terrain: 'UNKNOWN' },
    ]
    expect(prepareMovementTiles(visible)[0]!.isTerrainInterior).toBe(true)
  })

  it('updates route costs after a mutable map is blocked, reopened or repriced', () => {
    const tiles: HexTile[] = [
      {
        id: 'start',
        q: 0,
        r: 0,
        terrain: 'START',
        difficulty: 1,
        isBlocked: false,
      },
      {
        id: 'middle',
        q: 1,
        r: 0,
        terrain: 'JUNGLE',
        difficulty: 2,
        isBlocked: false,
      },
      {
        id: 'goal',
        q: 2,
        r: 0,
        terrain: 'GOAL',
        difficulty: 1,
        isBlocked: false,
      },
    ]
    const game = { map: { tiles, goalHexId: 'goal' } } as GameState
    const player = { position: 'start' } as PlayerState
    expect(routeCostToGoal(game, player)).toBe(6)
    tiles[1]!.isBlocked = true
    expect(routeCostToGoal(game, player)).toBe(Infinity)
    tiles[1]!.isBlocked = false
    tiles[1]!.difficulty = 3
    expect(routeCostToGoal(game, player)).toBe(8)
    expect(routeCostToGoal(game, { ...player, position: 'goal' })).toBe(0)
    expect(routeCostToGoal(game, { ...player, position: '' })).toBe(Infinity)
  })
})

it('matches independently relaxed route costs for every tile and multiple goals', () => {
  const terrain = ['JUNGLE', 'WATER', 'DESERT', 'RUBBLE', 'MOUNTAIN'] as const
  const tiles: HexTile[] = createHexGrid(2).map((tile, index) => ({
    ...tile,
    terrain: terrain[index % terrain.length]!,
    difficulty: (index % 4) + 1,
    isBlocked: index === 8,
  }))
  tiles.push({
    id: 'isolated',
    q: 100,
    r: 100,
    terrain: 'RUBBLE',
    difficulty: 1,
    isBlocked: false,
  })
  const goals = [tiles[0]!.id, tiles[17]!.id]
  tiles[0]!.terrain = 'GOAL'
  tiles[17]!.terrain = 'GOAL'
  const expected = new Map(goals.map((id) => [id, 0]))
  // Relax all edges without a priority queue, using the authoritative costs.
  for (let iteration = 0; iteration < tiles.length; iteration += 1) {
    for (const tile of tiles) {
      for (const neighbor of getNeighbors(tiles, tile)) {
        const requirements = getMoveRequirements(tile, neighbor, tiles)
        if (requirements.length === 0) continue
        const cost =
          (expected.get(neighbor.id) ?? Infinity) +
          requirements.reduce((sum, requirement) => sum + requirement.amount, 0)
        if (cost < (expected.get(tile.id) ?? Infinity))
          expected.set(tile.id, cost)
      }
    }
  }
  const game = {
    map: { tiles, goalHexId: goals[0], goalHexIds: goals },
  } as GameState
  const actual = getRouteCostsToGoal(game)
  for (const tile of tiles)
    expect(actual.get(tile.id)).toBe(expected.get(tile.id))
  expect(actual.has('isolated')).toBe(false)
})
