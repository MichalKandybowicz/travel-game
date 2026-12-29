import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { Server, type Socket as ServerSocket } from 'socket.io'
import {
  io as createClient,
  type Socket as ClientSocket,
} from 'socket.io-client'
import {
  createGameState,
  playCard,
  serializePublicGameState,
} from '../packages/game-engine/src/index.js'
import {
  EVENTS,
  type GameState,
  type GameStateUpdate,
} from '../packages/shared/src/index.js'
import { sendGameStateUpdate } from '../apps/server/src/gameStateUpdates.js'
import { applyGameStateUpdate } from '../apps/web/src/gameUpdates.js'

const http = createServer()
const server = new Server(http)
const clients: ClientSocket[] = []
const game = createGameState(
  'SYNCS',
  {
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
    fogMode: 'NONE',
    dragonCount: 0,
  },
  [{ id: 'player', name: 'Sync test' }],
)
game.status = 'ACTIVE'
game.currentPlayerId = 'player'
game.players[0]!.position = game.map.startHexIds![0]!

try {
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  assert(address && typeof address !== 'string')
  const url = `http://127.0.0.1:${address.port}`
  const connect = async (versioned = true) => {
    const client = createClient(url, {
      autoConnect: false,
      reconnection: false,
      transports: ['websocket'],
      auth: versioned ? { gameStateProtocol: 1 } : {},
    })
    clients.push(client)
    const socketPromise = new Promise<ServerSocket>((resolve) =>
      server.once('connection', resolve),
    )
    const connected = new Promise<void>((resolve, reject) => {
      client.once('connect', resolve)
      client.once('connect_error', reject)
    })
    client.connect()
    const [socket] = await Promise.all([socketPromise, connected])
    return { client, socket }
  }
  const receive = (
    client: ClientSocket,
    send: () => void,
  ): Promise<GameStateUpdate> =>
    new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('No game update within 5 seconds')),
        5000,
      )
      client.once(EVENTS.gameState, (update: GameStateUpdate) => {
        clearTimeout(timeout)
        resolve(update)
      })
      send()
    })
  const visible = (): GameState => serializePublicGameState(game, 'player')
  const { client, socket } = await connect()
  const first = await receive(client, () =>
    sendGameStateUpdate(socket, visible()),
  )
  assert(first.map)
  let cached = applyGameStateUpdate(undefined, undefined, first)!
  const card = game.players[0]!.hand[0]!
  assert(card)
  playCard(game, 'player', card.instanceId, 'MOVEMENT')
  const delta = await receive(client, () =>
    sendGameStateUpdate(socket, visible()),
  )
  assert(!('map' in delta))
  const afterCard = applyGameStateUpdate(cached.game, cached.mapVersion, delta)!
  assert.equal(afterCard.game.map, cached.game.map)
  assert.equal(
    afterCard.game.players[0]!.hand.length,
    game.players[0]!.hand.length,
  )
  cached = afterCard

  game.map.tiles[1]!.isBlocked = !game.map.tiles[1]!.isBlocked
  const changed = await receive(client, () =>
    sendGameStateUpdate(socket, visible()),
  )
  assert(changed.map)
  assert.notEqual(changed.mapVersion, cached.mapVersion)
  cached = applyGameStateUpdate(cached.game, cached.mapVersion, changed)!
  assert.equal(
    cached.game.map.tiles[1]!.isBlocked,
    game.map.tiles[1]!.isBlocked,
  )

  // Simulate a lost client cache. The decoder rejects a map-free update,
  // and a sync reply can restore it over the same connection.
  const mapFree = await receive(client, () =>
    sendGameStateUpdate(socket, visible()),
  )
  assert.equal(applyGameStateUpdate(undefined, undefined, mapFree), undefined)
  socket.on(EVENTS.gameSync, () => sendGameStateUpdate(socket, visible(), true))
  const restored = await receive(client, () => client.emit(EVENTS.gameSync))
  assert(restored.map)
  assert(applyGameStateUpdate(undefined, undefined, restored))

  const disconnected = new Promise<void>((resolve) =>
    socket.once('disconnect', () => resolve()),
  )
  client.disconnect()
  await disconnected
  const reconnected = await connect()
  const fresh = await receive(reconnected.client, () =>
    sendGameStateUpdate(reconnected.socket, visible()),
  )
  assert(fresh.map)
  assert(applyGameStateUpdate(undefined, undefined, fresh))

  const legacy = await connect(false)
  const oldProtocol = await receive(legacy.client, () =>
    sendGameStateUpdate(legacy.socket, visible()),
  )
  assert(oldProtocol.map)
  assert(!('mapVersion' in oldProtocol))

  const fullBytes = Buffer.byteLength(JSON.stringify(first))
  const updateBytes = Buffer.byteLength(JSON.stringify(delta))
  console.log(
    JSON.stringify(
      {
        tests:
          'initial map, card update, changed block, resync, reconnect, legacy client',
        tiles: game.map.tiles.length,
        fullBytes,
        updateBytes,
        reductionPercent: Number(
          (100 * (1 - updateBytes / fullBytes)).toFixed(1),
        ),
      },
      null,
      2,
    ),
  )
} finally {
  clients.forEach((client) => client.disconnect())
  await new Promise<void>((resolve) => server.close(() => resolve()))
}
