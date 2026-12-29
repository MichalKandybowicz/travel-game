import { describe, expect, it, vi } from 'vitest'
import type { Socket } from 'socket.io'
import { EVENTS, type GameState } from '../../../packages/shared/src/index.js'
import {
  createGameStateEncoder,
  resetGameStateUpdates,
  sendGameStateUpdate,
} from './gameStateUpdates.js'

const makeGame = (): GameState =>
  ({
    id: 'game',
    roomCode: 'ROOM',
    map: {
      startHexId: 'start',
      goalHexId: 'goal',
      tiles: [
        {
          id: 'start',
          q: 0,
          r: 0,
          terrain: 'START',
          difficulty: 1,
          isBlocked: false,
        },
        {
          id: 'hidden',
          q: 1,
          r: 0,
          terrain: 'UNKNOWN',
          difficulty: -1,
          isBlocked: true,
        },
      ],
      stats: { routeCount: 1 },
    },
    players: [{ id: 'player', position: 'start', availableGold: 0 }],
    dragons: [],
  }) as unknown as GameState

const fakeSocket = (protocol: number | undefined = 1) =>
  ({
    handshake: { auth: { gameStateProtocol: protocol } },
    emit: vi.fn(),
  }) as unknown as Socket

describe('versioned public maps', () => {
  it('sends the first map and omits it from later player, card and dragon updates', () => {
    const encode = createGameStateEncoder()
    const game = makeGame()
    const first = encode(game)
    expect(first.map).toEqual(game.map)
    const changed = structuredClone(game)
    changed.players[0]!.availableGold = 2
    changed.players[0]!.position = 'hidden'
    changed.dragons = [{ id: 'dragon', position: 'hidden', homePetalId: 1 }]
    const update = encode(changed)
    expect(update).not.toHaveProperty('map')
    expect(update.mapVersion).toBe(first.mapVersion)
    expect(update.players).toEqual(changed.players)
    expect(update.dragons).toEqual(changed.dragons)
  })

  it('detects in-place fog, cost, block and metadata changes', () => {
    const encode = createGameStateEncoder()
    const game = makeGame()
    let previous = encode(game).mapVersion
    const changes = [
      () => {
        game.map.tiles[1]!.terrain = 'JUNGLE'
      },
      () => {
        game.map.tiles[1]!.difficulty = 3
      },
      () => {
        game.map.tiles[1]!.isBlocked = false
      },
      () => {
        game.map.tiles[1]!.difficulty = -1
      },
      () => {
        game.map.goalHexId = ''
      },
      () => {
        game.map.stats.routeCount = 2
      },
    ]
    for (const change of changes) {
      change()
      const update = encode(game)
      expect(update.map).toEqual(game.map)
      expect(update.mapVersion).not.toBe(previous)
      previous = update.mapVersion
    }
  })

  it('sends a fresh map on game changes and on explicit resynchronization', () => {
    const encode = createGameStateEncoder()
    const game = makeGame()
    const first = encode(game)
    const sync = encode(structuredClone(game), true)
    expect(sync.mapVersion).toBe(first.mapVersion)
    expect(sync.map).toEqual(game.map)
    const restarted = encode({ ...game, id: 'new-game' })
    expect(restarted.map).toEqual(game.map)
    expect(restarted.mapVersion).not.toBe(first.mapVersion)
  })

  it('keeps different viewers and sockets independent', () => {
    const hidden = makeGame()
    const revealed = structuredClone(hidden)
    revealed.map.tiles[1]!.terrain = 'WATER'
    revealed.map.tiles[1]!.difficulty = 2
    const first = fakeSocket()
    const second = fakeSocket()
    sendGameStateUpdate(first, hidden)
    sendGameStateUpdate(second, revealed)
    expect(vi.mocked(first.emit).mock.calls[0]![1].map.tiles[1].terrain).toBe(
      'UNKNOWN',
    )
    expect(vi.mocked(second.emit).mock.calls[0]![1].map.tiles[1].terrain).toBe(
      'WATER',
    )
    sendGameStateUpdate(first, hidden)
    expect(vi.mocked(first.emit).mock.calls[1]![1]).not.toHaveProperty('map')
    resetGameStateUpdates(first)
    sendGameStateUpdate(first, hidden)
    expect(vi.mocked(first.emit).mock.calls[2]![1].map).toEqual(hidden.map)
  })

  it('retains the full-state protocol for clients without the capability', () => {
    const socket = fakeSocket(0)
    const game = makeGame()
    sendGameStateUpdate(socket, game)
    sendGameStateUpdate(socket, game)
    expect(socket.emit).toHaveBeenNthCalledWith(2, EVENTS.gameState, game)
  })
})
