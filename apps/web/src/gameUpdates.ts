import type { GameState, GameStateUpdate, HexTile } from '@shared'

const sameTile = (left: HexTile, right: HexTile): boolean => {
  const keys = Object.keys(left) as Array<keyof HexTile>
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => left[key] === right[key])
  )
}

// Socket.IO decodes a fresh map on every action, including playing a card.
// Keep the tile array stable only when every field matches, so map geometry
// remains memoized while fog, terrain changes and seals still invalidate it.
export const reuseUnchangedMapTiles = (
  previous: GameState | undefined,
  incoming: GameState,
): GameState => {
  if (
    !previous ||
    previous.id !== incoming.id ||
    previous.map.tiles.length !== incoming.map.tiles.length ||
    !previous.map.tiles.every((tile, index) =>
      sameTile(tile, incoming.map.tiles[index]!),
    )
  )
    return incoming
  return { ...incoming, map: { ...incoming.map, tiles: previous.map.tiles } }
}

export const applyGameStateUpdate = (
  previous: GameState | undefined,
  previousMapVersion: string | undefined,
  update: GameStateUpdate | GameState,
): { game: GameState; mapVersion: string | undefined } | undefined => {
  if (!('mapVersion' in update)) {
    return {
      game: reuseUnchangedMapTiles(previous, update),
      mapVersion: undefined,
    }
  }
  const { mapVersion, map, ...state } = update
  if (map) {
    return {
      game: reuseUnchangedMapTiles(previous, { ...state, map }),
      mapVersion,
    }
  }
  if (
    !previous ||
    previous.id !== state.id ||
    previous.roomCode !== state.roomCode ||
    previousMapVersion !== mapVersion
  )
    return undefined
  return { game: { ...state, map: previous.map }, mapVersion }
}
