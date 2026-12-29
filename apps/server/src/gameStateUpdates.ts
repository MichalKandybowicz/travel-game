import type { Socket } from 'socket.io'
import {
  EVENTS,
  type GameState,
  type GameStateUpdate,
} from '../../../packages/shared/src/index.js'

export const createGameStateEncoder = () => {
  let previous:
    | { gameId: string; roomCode: string; mapJson: string; version: string }
    | undefined
  let revision = 0
  return (game: GameState, forceMap = false): GameStateUpdate => {
    // Compare the public, viewer-specific map. Never cache or transmit the
    // authoritative map here: fog can expose different fields to each player.
    const mapJson = JSON.stringify(game.map)
    const changed =
      !previous ||
      previous.gameId !== game.id ||
      previous.roomCode !== game.roomCode ||
      previous.mapJson !== mapJson
    if (changed) {
      revision += 1
      previous = {
        gameId: game.id,
        roomCode: game.roomCode,
        mapJson,
        version: `${game.id}:${revision}`,
      }
    }
    const { map, ...state } = game
    return {
      ...state,
      mapVersion: previous!.version,
      ...(changed || forceMap ? { map } : {}),
    }
  }
}

const encoders = new WeakMap<
  Socket,
  ReturnType<typeof createGameStateEncoder>
>()

export const resetGameStateUpdates = (socket: Socket): void => {
  encoders.delete(socket)
}

export const sendGameStateUpdate = (
  socket: Socket,
  game: GameState,
  forceMap = false,
): void => {
  // Already-open older clients can keep receiving complete states until reload.
  if (socket.handshake.auth.gameStateProtocol !== 1) {
    socket.emit(EVENTS.gameState, game)
    return
  }
  let encode = encoders.get(socket)
  if (!encode) {
    encode = createGameStateEncoder()
    encoders.set(socket, encode)
  }
  socket.emit(EVENTS.gameState, encode(game, forceMap))
}
