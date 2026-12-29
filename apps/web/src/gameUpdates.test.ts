import { describe, expect, it } from 'vitest'
import type { GameState, HexTile } from '@shared'
import { applyGameStateUpdate, reuseUnchangedMapTiles } from './gameUpdates.js'

const makeGame = (): GameState =>
  ({
    id: 'game',
    map: {
      tiles: [
        {
          id: 'a',
          q: 0,
          r: 0,
          terrain: 'UNKNOWN',
          difficulty: -1,
          isBlocked: true,
        },
        {
          id: 'b',
          q: 1,
          r: 0,
          terrain: 'JUNGLE',
          difficulty: 1,
          isBlocked: false,
        },
      ],
      goalHexId: '',
    },
    players: [],
  }) as unknown as GameState

describe('incoming game snapshots', () => {
  it('retains unchanged geometry while accepting updated player state and map metadata', () => {
    const previous = makeGame()
    const incoming = structuredClone(previous)
    incoming.players = [
      { id: 'player', availableGold: 3 },
    ] as GameState['players']
    incoming.map.goalHexId = 'b'
    const result = reuseUnchangedMapTiles(previous, incoming)
    expect(result.map.tiles).toBe(previous.map.tiles)
    expect(result.players).toBe(incoming.players)
    expect(result.map.goalHexId).toBe('b')
    expect(incoming.map.tiles).not.toBe(previous.map.tiles)
  })

  it.each([
    { terrain: 'WATER' },
    { difficulty: 2 },
    { isBlocked: true },
    { isTerrainInterior: true },
    { petalId: 2 },
    { specialType: 'CAMP' },
    { q: 2 },
    { r: 2 },
    { id: 'replacement' },
  ] satisfies Array<Partial<HexTile>>)(
    'invalidates geometry on tile changes: %j',
    (change) => {
      const previous = makeGame()
      const incoming = structuredClone(previous)
      Object.assign(incoming.map.tiles[1]!, change)
      expect(reuseUnchangedMapTiles(previous, incoming)).toBe(incoming)
    },
  )

  it('updates when fog reveals a tile or hides a known cost again', () => {
    const hidden = makeGame()
    const revealed = structuredClone(hidden)
    Object.assign(revealed.map.tiles[0]!, {
      terrain: 'WATER',
      difficulty: 2,
      isBlocked: false,
    })
    expect(reuseUnchangedMapTiles(hidden, revealed)).toBe(revealed)
    expect(reuseUnchangedMapTiles(revealed, hidden)).toBe(hidden)
  })

  it('does not reuse arrays across games, added tiles or reordered tiles', () => {
    const previous = makeGame()
    const other = structuredClone(previous)
    other.id = 'other-game'
    expect(reuseUnchangedMapTiles(previous, other)).toBe(other)
    const extended = structuredClone(previous)
    extended.map.tiles.push({ ...extended.map.tiles[0]!, id: 'c' })
    expect(reuseUnchangedMapTiles(previous, extended)).toBe(extended)
    const reordered = structuredClone(previous)
    reordered.map.tiles.reverse()
    expect(reuseUnchangedMapTiles(previous, reordered)).toBe(reordered)
    expect(reuseUnchangedMapTiles(undefined, previous)).toBe(previous)
  })
})

describe('map-free state updates', () => {
  const firstUpdate = () => ({
    ...makeGame(),
    roomCode: 'ROOM',
    mapVersion: 'game:1',
  })

  it('accepts a full snapshot and preserves its map through map-free updates', () => {
    const first = firstUpdate()
    const initial = applyGameStateUpdate(undefined, undefined, first)!
    const { map, ...delta } = first
    void map
    const players = [{ id: 'player', availableGold: 4 }] as GameState['players']
    const applied = applyGameStateUpdate(initial.game, initial.mapVersion, {
      ...delta,
      players,
    })!
    expect(applied.game.map).toBe(initial.game.map)
    expect(applied.game.players).toBe(players)
    expect(applied.game).not.toHaveProperty('mapVersion')
    expect(applied.mapVersion).toBe(first.mapVersion)
  })

  it('requires a new snapshot when a map is missing, mismatched, or belongs to another game', () => {
    const first = firstUpdate()
    const { map, ...delta } = first
    void map
    const initial = applyGameStateUpdate(undefined, undefined, first)!
    expect(
      applyGameStateUpdate(undefined, first.mapVersion, delta),
    ).toBeUndefined()
    expect(
      applyGameStateUpdate(initial.game, 'different', delta),
    ).toBeUndefined()
    expect(
      applyGameStateUpdate(initial.game, first.mapVersion, {
        ...delta,
        id: 'other',
      }),
    ).toBeUndefined()
    expect(
      applyGameStateUpdate(initial.game, first.mapVersion, {
        ...delta,
        roomCode: 'OTHER',
      }),
    ).toBeUndefined()
  })

  it('installs changed visibility and drops expired state instead of retaining old fields', () => {
    const first = firstUpdate()
    const initial = applyGameStateUpdate(undefined, undefined, first)!
    initial.game.marketLockedUntilPlayerId = 'player'
    const changed = structuredClone(first)
    changed.mapVersion = 'game:2'
    Object.assign(changed.map.tiles[0]!, {
      terrain: 'WATER',
      difficulty: 2,
      isBlocked: false,
    })
    const next = applyGameStateUpdate(
      initial.game,
      initial.mapVersion,
      changed,
    )!
    expect(next.game.map.tiles[0]!.terrain).toBe('WATER')
    expect(next.game).not.toHaveProperty('marketLockedUntilPlayerId')
    const hiddenAgain = applyGameStateUpdate(next.game, next.mapVersion, {
      ...first,
      mapVersion: 'game:3',
    })!
    expect(hiddenAgain.game.map.tiles[0]!.terrain).toBe('UNKNOWN')
  })

  it('still accepts full snapshots from an older server', () => {
    const game = makeGame()
    const applied = applyGameStateUpdate(undefined, undefined, game)!
    expect(applied.game).toBe(game)
    expect(applied.mapVersion).toBeUndefined()
  })
})
