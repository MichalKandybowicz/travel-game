import cors from '@fastify/cors'
import Fastify from 'fastify'
import { randomUUID } from 'node:crypto'
import { MongoServerError } from 'mongodb'
import { Server, type Socket } from 'socket.io'
import { z } from 'zod'
import {
  buyCard,
  chooseStart,
  chooseCampReward,
  createGameState,
  canAffordMove,
  endTurn,
  movePlayer,
  moveDragon,
  playCard,
  undoCardPlay,
  useActionCard as activateActionCard,
  discardCard,
  removePlayer,
  serializePublicGameState,
  getRouteCostsToGoal,
  useToken as activateToken,
} from '../../../packages/game-engine/src/index.js'
import {
  generateMap,
  getNeighbors,
} from '../../../packages/map-generator/src/index.js'
import {
  EVENTS,
  CARD_BY_ID,
  TOKEN_BY_TYPE,
  PLAYER_COLORS,
  PLAYER_SYMBOLS,
  getMaximumPlayers,
  roomCodeSchema,
  roomCreateSchema,
  roomJoinSchema,
  roomUpdateSettingsSchema,
  roomUpdateMapSchema,
  roomUpdateAppearanceSchema,
  roomUpdatePlayerNameSchema,
  roomReorderPlayersSchema,
  roomBotSchema,
  customMapPayloadSchema,
  playCardSchema,
  devAddCardSchema,
  useActionCardSchema,
  discardCardSchema,
  movePlayerSchema,
  moveDragonSchema,
  buyCardSchema,
  useTokenSchema,
  chooseCampRewardSchema,
  chooseStartSchema,
  type GameError,
  type CardDefinition,
  type CardInstance,
  type GameState,
  type HexTile,
  type PlayerState,
  type TokenType,
  type RoomState,
  type SessionState,
} from '../../../packages/shared/src/index.js'
import {
  findAccountByToken,
  hashToken,
  loginAccount,
  registerAccount,
} from './auth.js'
import {
  buildBotKnowledge,
  canReachWithHand,
  cardMovementFor,
  chooseBotSealHex,
  chooseBotStart,
  findBotTurnRouteIgnoringTemporaryBlocks,
  isBotStepTemporarilyBlocked,
  nextPlannedBotStep,
} from './botMovement.js'
import {
  connectStorage,
  type AccountRecord,
  type RoomPlayerRecord,
  type RoomRecord,
} from './storage.js'
import {
  resetGameStateUpdates,
  sendGameStateUpdate,
} from './gameStateUpdates.js'
import { normalizeLobbyFogSettings } from './fogSettings.js'
import { addDevCard, devToolsEnabled } from './devTools.js'
import { normalizeCustomMap } from './customMapValidation.js'

const storage = await connectStorage(
  process.env.MONGO_URL ?? 'mongodb://127.0.0.1:27017/travel_game',
)
const roomStore = new Map<string, RoomRecord>(
  (await storage.loadRooms()).map((room) => [room.roomCode, room]),
)
const shapeCache = new WeakMap<
  RoomRecord,
  { settingsKey: string; shape: NonNullable<RoomState['mapShape']> }
>()

const getRoomMapShape = (room: RoomRecord): RoomState['mapShape'] => {
  if (room.status !== 'LOBBY') return undefined
  if (room.customMap) {
    return room.customMap.tiles.map(({ q, r, petalId }) => ({
      q,
      r,
      petalId: petalId ?? 0,
    }))
  }
  const settingsKey = JSON.stringify(room.settings)
  const cached = shapeCache.get(room)
  if (cached?.settingsKey === settingsKey) return cached.shape
  try {
    const shape = generateMap(room.settings).tiles.map(({ q, r, petalId }) => ({
      q,
      r,
      petalId: petalId ?? 0,
    }))
    shapeCache.set(room, { settingsKey, shape })
    return shape
  } catch {
    return undefined
  }
}

const buildRoomCode = (): string =>
  Math.random().toString(36).slice(2, 7).toUpperCase()

const serializeRoom = (room: RoomRecord): RoomState => ({
  id: room.id,
  roomCode: room.roomCode,
  hostPlayerId: room.hostPlayerId,
  players: room.players.map((player) => ({
    id: player.id,
    name: player.name,
    ...(player.isBot ? { isBot: true } : {}),
    ...(player.color ? { color: player.color } : {}),
    ...(player.symbol ? { symbol: player.symbol } : {}),
    connected: player.connected,
    isReady: true,
  })),
  settings: room.settings,
  status: room.status,
  seed: room.seed,
  ...(room.customMapId ? { customMapId: room.customMapId } : {}),
  ...(room.customMapName ? { customMapName: room.customMapName } : {}),
  ...(room.status === 'LOBBY' && room.customMap
    ? { customMap: room.customMap }
    : {}),
  mapShape: getRoomMapShape(room),
})

const emitRoom = async (io: Server, room: RoomRecord): Promise<void> => {
  await storage.saveRoom(room)
  io.to(room.roomCode).emit(EVENTS.roomUpdate, serializeRoom(room))
  if (room.gameState) {
    let routeCosts: ReturnType<typeof getRouteCostsToGoal> | undefined
    for (const player of room.players) {
      if (!player.socketId) {
        continue
      }
      const socket = io.sockets.sockets.get(player.socketId)
      if (!socket) continue
      routeCosts ??= getRouteCostsToGoal(room.gameState)
      sendGameStateUpdate(
        socket,
        serializePublicGameState(room.gameState, player.id, { routeCosts }),
      )
    }
  }
}

const logGameAction = (
  room: RoomRecord,
  playerId: string,
  action: string,
  details: Record<string, unknown> = {},
): void => {
  const game = room.gameState
  const player = room.players.find((entry) => entry.id === playerId)
  fastify.log.info(
    {
      event: 'game_action',
      action,
      roomCode: room.roomCode,
      playerId,
      playerName: player?.name,
      isBot: player?.isBot === true,
      turnNumber: game?.turnNumber,
      roundNumber: game?.roundNumber,
      currentPlayerId: game?.currentPlayerId,
      ...details,
    },
    `${player?.name ?? playerId}: ${action}`,
  )
}

const isGameError = (caught: unknown): caught is GameError =>
  typeof caught === 'object' &&
  caught !== null &&
  'code' in caught &&
  'message' in caught

const botRooms = new Set<string>()

const wait = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds))

const cardPlanScore = (
  card: CardDefinition,
  from: HexTile,
  target: HexTile,
): number => cardMovementFor(card, from, target) * 10 + card.goldValue

const chooseBotPurchase = (
  game: GameState,
  player: PlayerState,
  from: HexTile,
  target: HexTile,
): CardDefinition | undefined => {
  const possibleGold =
    player.availableGold +
    player.hand.reduce(
      (sum, card) => sum + (CARD_BY_ID[card.cardId]?.goldValue ?? 0),
      0,
    )
  return game.market
    .map((cardId) => CARD_BY_ID[cardId])
    .filter((card): card is CardDefinition => Boolean(card))
    .filter((card) => card.type === 'MOVEMENT')
    .filter((card) => card.purchaseCost <= possibleGold)
    .sort(
      (left, right) =>
        cardPlanScore(right, from, target) -
        right.purchaseCost -
        (cardPlanScore(left, from, target) - left.purchaseCost),
    )[0]
}

const canBotUseMarket = (game: GameState, player: PlayerState): boolean =>
  !player.hasBoughtThisTurn &&
  !game.marketLockedUntilPlayerId &&
  !player.marketBlocked

const getBotPurchaseCost = (
  player: PlayerState,
  purchase: CardDefinition,
): number => purchase.purchaseCost + (player.nextPurchaseCostIncrease ?? 0)

const chooseBotGoldCardForPurchase = (
  game: GameState,
  player: PlayerState,
  from: HexTile,
  target: HexTile,
):
  | { card: CardInstance; purchase: CardDefinition; purchaseCost: number }
  | undefined => {
  if (!canBotUseMarket(game, player)) return undefined
  const purchase = chooseBotPurchase(game, player, from, target)
  if (!purchase) return undefined

  const purchaseCost = getBotPurchaseCost(player, purchase)
  if (purchaseCost <= player.availableGold) return undefined

  const possibleGold =
    player.availableGold +
    player.hand.reduce(
      (sum, card) => sum + (CARD_BY_ID[card.cardId]?.goldValue ?? 0),
      0,
    )
  if (possibleGold < purchaseCost) return undefined

  const candidates = player.hand
    .flatMap((card) => {
      const definition = CARD_BY_ID[card.cardId]
      return definition && definition.goldValue > 0
        ? [{ card, definition }]
        : []
    })
    .sort((left, right) => {
      const leftScore = cardPlanScore(left.definition, from, target)
      const rightScore = cardPlanScore(right.definition, from, target)
      const leftMovement = cardMovementFor(
        left.definition,
        from,
        target,
        player,
      )
      const rightMovement = cardMovementFor(
        right.definition,
        from,
        target,
        player,
      )
      return (
        leftMovement - rightMovement ||
        leftScore - rightScore ||
        left.definition.goldValue - right.definition.goldValue
      )
    })

  const uselessCard = candidates.find(
    ({ definition }) => cardMovementFor(definition, from, target, player) <= 0,
  )
  const card = uselessCard?.card ?? candidates[0]?.card
  return card ? { card, purchase, purchaseCost } : undefined
}

const chooseBotAffordablePurchase = (
  game: GameState,
  player: PlayerState,
  from: HexTile,
  target: HexTile,
): { purchase: CardDefinition; purchaseCost: number } | undefined => {
  if (!canBotUseMarket(game, player)) return undefined
  const purchase = chooseBotPurchase(game, player, from, target)
  if (!purchase) return undefined
  const purchaseCost = getBotPurchaseCost(player, purchase)
  return purchaseCost <= player.availableGold
    ? { purchase, purchaseCost }
    : undefined
}

const chooseBotGoldCard = (
  player: PlayerState,
  from: HexTile,
  target: HexTile,
): CardInstance | undefined => {
  const upcoming = player.drawPile
    .slice(0, 5)
    .map((card) => CARD_BY_ID[card.cardId])
    .filter((card): card is CardDefinition => Boolean(card))
  const weakestUpcomingScore = upcoming.length
    ? Math.max(...upcoming.map((card) => cardPlanScore(card, from, target)))
    : 0

  const candidates = player.hand
    .map((card) => ({ card, definition: CARD_BY_ID[card.cardId] }))
    .filter(
      (entry): entry is { card: CardInstance; definition: CardDefinition } =>
        Boolean(entry.definition),
    )
    .filter((entry) => entry.definition.type === 'MOVEMENT')
    .sort((left, right) => {
      const leftScore = cardPlanScore(left.definition, from, target)
      const rightScore = cardPlanScore(right.definition, from, target)
      const leftReplaceable =
        leftScore === 0 || weakestUpcomingScore > leftScore ? 0 : 1
      const rightReplaceable =
        rightScore === 0 || weakestUpcomingScore > rightScore ? 0 : 1
      return (
        leftReplaceable - rightReplaceable ||
        leftScore - rightScore ||
        right.definition.goldValue - left.definition.goldValue
      )
    })
  const replaceable = candidates.find((entry) => {
    const score = cardPlanScore(entry.definition, from, target)
    return score === 0 || weakestUpcomingScore > score
  })
  if (replaceable) return replaceable.card

  if (player.hand.length >= 5 && !canReachWithHand(player, from, target)) {
    const movementCard = candidates[0]?.card
    if (movementCard) return movementCard
  }
  return player.hand.find((card) => CARD_BY_ID[card.cardId]?.type === 'ACTION')
}

const chooseBotToken = (
  game: GameState,
  player: PlayerState,
  from: HexTile,
  target: HexTile,
): { tokenInstanceId: string; targetPlayerId?: string } | undefined => {
  if (
    player.tokenUsedInRound === (game.roundNumber ?? 1) ||
    !player.tokens?.length
  ) {
    return undefined
  }

  const canMoveNow = canAffordMove(player, from, target)
  const canMoveWithCards = canReachWithHand(player, from, target)
  const movementToken = player.tokens.find((token) => {
    const effect = TOKEN_BY_TYPE[token.type].effect
    if (effect.kind !== 'MOVEMENT') return false
    const bonusPool = {
      ...player.availableMovement,
      [effect.movementType]:
        player.availableMovement[effect.movementType] + effect.value,
    }
    return (
      !canMoveNow &&
      !canMoveWithCards &&
      (canAffordMove(
        { ...player, availableMovement: bonusPool },
        from,
        target,
      ) ||
        canReachWithHand(player, from, target, bonusPool))
    )
  })
  if (movementToken) return { tokenInstanceId: movementToken.instanceId }

  const goldToken = player.tokens
    .map((token) => ({ token, effect: TOKEN_BY_TYPE[token.type].effect }))
    .filter(
      (
        entry,
      ): entry is {
        token: (typeof player.tokens)[number]
        effect: { kind: 'GOLD'; value: 2 | 3 | 4 }
      } => entry.effect.kind === 'GOLD',
    )
    .sort((left, right) => left.effect.value - right.effect.value)
    .find(({ effect }) =>
      game.market.some((cardId) => {
        const card = CARD_BY_ID[cardId]
        return (
          card &&
          card.purchaseCost > player.availableGold &&
          card.purchaseCost <= player.availableGold + effect.value
        )
      }),
    )
  if (goldToken) return { tokenInstanceId: goldToken.token.instanceId }

  if (!canMoveWithCards) {
    const drawToken = player.tokens.find((token) => token.type === 'DRAW_CARD')
    if (drawToken) return { tokenInstanceId: drawToken.instanceId }
  }

  if (!chooseBotPurchase(game, player, from, target)) {
    const refreshToken = player.tokens.find(
      (token) => token.type === 'REFRESH_MARKET',
    )
    if (refreshToken) return { tokenInstanceId: refreshToken.instanceId }
  }

  const skipToken = player.tokens.find(
    (token) => token.type === 'CURSE_SKIP_LEADER',
  )
  if (skipToken) return { tokenInstanceId: skipToken.instanceId }

  const removableTarget = game.players.find(
    (opponent) =>
      opponent.id !== player.id &&
      opponent.drawPile.length + opponent.discardPile.length > 0,
  )
  const removeToken = player.tokens.find(
    (token) => token.type === 'CURSE_REMOVE_CARD',
  )
  if (removeToken && removableTarget) {
    return {
      tokenInstanceId: removeToken.instanceId,
      targetPlayerId: removableTarget.id,
    }
  }

  const marketCurse = player.tokens.find(
    (token) => token.type === 'CURSE_MARKET',
  )
  if (marketCurse && !game.marketLockedUntilPlayerId) {
    return { tokenInstanceId: marketCurse.instanceId }
  }
  return undefined
}

const runBotTurns = async (io: Server, room: RoomRecord): Promise<void> => {
  if (botRooms.has(room.roomCode)) return
  botRooms.add(room.roomCode)
  let plannedTurn:
    | {
        playerId: string
        turnNumber: number
        route: HexTile[]
      }
    | undefined
  try {
    for (let action = 0; action < 60; action += 1) {
      const game = room.gameState
      if (!game || game.status === 'FINISHED') return
      const bot = room.players.find(
        (player) => player.id === game.currentPlayerId && player.isBot,
      )
      if (!bot) return

      await wait(350)
      if (game.status === 'CHOOSING_START') {
        const knowledge = buildBotKnowledge(game, bot.id)
        const botKnowledge = knowledge.players.find(
          (entry) => entry.id === bot.id,
        )!
        const hexId = chooseBotStart(knowledge, botKnowledge)
        if (!hexId) return
        chooseStart(game, bot.id, hexId)
        logGameAction(room, bot.id, 'choose_start', { hexId })
        await emitRoom(io, room)
        continue
      }

      const player = game.players.find((entry) => entry.id === bot.id)!
      if (player.pendingCampReward) {
        const tokenType = player.pendingCampReward.options[0]
        chooseCampReward(game, bot.id, tokenType)
        logGameAction(room, bot.id, 'choose_camp_reward', { tokenType })
        await emitRoom(io, room)
        continue
      }
      if ((player.pendingDiscardCount ?? 0) > 0) {
        const discard = player.hand.find(
          (card) => CARD_BY_ID[card.cardId]?.type === 'MOVEMENT',
        )
        if (!discard) return
        discardCard(game, bot.id, discard.instanceId)
        logGameAction(room, bot.id, 'discard_card', {
          cardInstanceId: discard.instanceId,
          reason: 'action_card',
        })
        await emitRoom(io, room)
        continue
      }
      const currentTile = game.map.tiles.find(
        (tile) => tile.id === player.position,
      )!
      const knowledge = buildBotKnowledge(game, bot.id)
      const botKnowledge = knowledge.players.find(
        (entry) => entry.id === bot.id,
      )!
      if (
        plannedTurn?.playerId !== bot.id ||
        plannedTurn.turnNumber !== game.turnNumber ||
        !plannedTurn.route.some((tile) => tile.id === player.position)
      ) {
        plannedTurn = {
          playerId: bot.id,
          turnNumber: game.turnNumber,
          route: findBotTurnRouteIgnoringTemporaryBlocks(
            knowledge,
            botKnowledge,
          ),
        }
      }
      const target = nextPlannedBotStep(plannedTurn.route, player.position)
      if (!target) {
        endTurn(game, bot.id)
        logGameAction(room, bot.id, 'end_turn', {
          reason: 'no_route_to_goal',
        })
        await emitRoom(io, room)
        continue
      }
      const sealHexId = chooseBotSealHex(knowledge, botKnowledge, target.id)
      const actionCard = player.hand.find((card) => {
        const definition = CARD_BY_ID[card.cardId]
        const effect = definition?.actionEffect
        return (
          effect === 'GUIDE' ||
          effect === 'SECOND_WIND' ||
          effect === 'STEAL_PLANS' ||
          effect === 'PHASE_WALK' ||
          effect === 'RESHUFFLE_HAND' ||
          effect === 'PROTECTIVE_CIRCLE' ||
          (definition?.actionCategory === 'CURSE' &&
            (effect !== 'HEX_SEAL' || !!sealHexId))
        )
      })
      if (actionCard) {
        const definition = CARD_BY_ID[actionCard.cardId]!
        const effect = definition.actionEffect
        let targetHexId = effect === 'HEX_SEAL' ? sealHexId : undefined
        const targetPlayerId =
          definition.actionCategory === 'CURSE' && effect !== 'HEX_SEAL'
            ? game.players.find(
                (candidate) =>
                  candidate.id !== bot.id &&
                  (effect !== 'STEAL_PLANS' || candidate.hand.length > 0),
              )?.id
            : undefined
        if (effect === 'RESHUFFLE_HAND' && targetPlayerId) {
          const targetPlayer = game.players.find(
            (candidate) => candidate.id === targetPlayerId,
          )
          const targetTile = game.map.tiles.find(
            (tile) => tile.id === targetPlayer?.position,
          )
          targetHexId = targetTile
            ? getNeighbors(game.map.tiles, targetTile).find(
                (tile) =>
                  !tile.isBlocked &&
                  !['MOUNTAIN', 'UNKNOWN'].includes(tile.terrain) &&
                  !game.players.some((player) => player.position === tile.id),
              )?.id
            : undefined
        }
        if (
          definition.actionCategory !== 'CURSE' ||
          targetPlayerId ||
          targetHexId
        ) {
          activateActionCard(
            game,
            bot.id,
            actionCard.instanceId,
            targetPlayerId,
            targetHexId,
          )
          logGameAction(room, bot.id, 'use_action_card', {
            cardInstanceId: actionCard.instanceId,
            cardId: actionCard.cardId,
            targetPlayerId,
            targetHexId,
          })
          await emitRoom(io, room)
          continue
        }
      }
      if (isBotStepTemporarilyBlocked(game, player, target.id)) {
        const affordablePurchase = chooseBotAffordablePurchase(
          game,
          player,
          currentTile,
          target,
        )
        if (affordablePurchase) {
          buyCard(game, bot.id, affordablePurchase.purchase.id)
          logGameAction(room, bot.id, 'buy_card', {
            cardId: affordablePurchase.purchase.id,
            purchaseCost: affordablePurchase.purchaseCost,
            reason: 'route_temporarily_blocked',
          })
          await emitRoom(io, room)
          continue
        }

        const goldForPurchase = chooseBotGoldCardForPurchase(
          game,
          player,
          currentTile,
          target,
        )
        if (goldForPurchase) {
          playCard(game, bot.id, goldForPurchase.card.instanceId, 'GOLD')
          logGameAction(room, bot.id, 'play_card', {
            cardId: goldForPurchase.card.cardId,
            mode: 'GOLD',
            targetPurchaseCardId: goldForPurchase.purchase.id,
            targetPurchaseCost: goldForPurchase.purchaseCost,
            reason: 'route_temporarily_blocked_prepare_purchase',
          })
          await emitRoom(io, room)
          continue
        }

        endTurn(game, bot.id)
        logGameAction(room, bot.id, 'end_turn', {
          reason: 'route_temporarily_blocked',
          targetHexId: target.id,
        })
        await emitRoom(io, room)
        continue
      }
      const legalMove = canAffordMove(
        player,
        currentTile,
        target,
        game.map.tiles,
        game.dragons,
      )

      if (legalMove) {
        movePlayer(game, bot.id, target.id)
        logGameAction(room, bot.id, 'move', {
          targetHexId: target.id,
          terrain: target.terrain,
          difficulty: target.difficulty,
        })
        if (game.winnerId) room.status = 'FINISHED'
        await emitRoom(io, room)
        continue
      }

      const tokenChoice = chooseBotToken(game, player, currentTile, target)
      if (tokenChoice) {
        activateToken(
          game,
          bot.id,
          tokenChoice.tokenInstanceId,
          tokenChoice.targetPlayerId,
        )
        logGameAction(room, bot.id, 'use_token', tokenChoice)
        await emitRoom(io, room)
        continue
      }

      const movementCard = canReachWithHand(
        player,
        currentTile,
        target,
        undefined,
        game.map.tiles,
        game.dragons,
      )
        ? player.hand
            .filter((card) => {
              const definition = CARD_BY_ID[card.cardId]
              return (
                definition?.type === 'MOVEMENT' &&
                cardMovementFor(
                  definition,
                  currentTile,
                  target,
                  player,
                  game.map.tiles,
                  game.dragons,
                ) > 0
              )
            })
            .sort(
              (left, right) =>
                cardMovementFor(
                  CARD_BY_ID[right.cardId]!,
                  currentTile,
                  target,
                  player,
                  game.map.tiles,
                  game.dragons,
                ) -
                cardMovementFor(
                  CARD_BY_ID[left.cardId]!,
                  currentTile,
                  target,
                  player,
                  game.map.tiles,
                  game.dragons,
                ),
            )[0]
        : undefined
      if (movementCard) {
        playCard(game, bot.id, movementCard.instanceId, 'MOVEMENT')
        logGameAction(room, bot.id, 'play_card', {
          cardId: movementCard.cardId,
          mode: 'MOVEMENT',
        })
        await emitRoom(io, room)
        continue
      }

      const affordablePurchase = chooseBotAffordablePurchase(
        game,
        player,
        currentTile,
        target,
      )
      if (affordablePurchase) {
        buyCard(game, bot.id, affordablePurchase.purchase.id)
        logGameAction(room, bot.id, 'buy_card', {
          cardId: affordablePurchase.purchase.id,
          purchaseCost: affordablePurchase.purchaseCost,
          curseSurcharge: player.nextPurchaseCostIncrease ?? 0,
          reason: 'movement_unavailable',
        })
        await emitRoom(io, room)
        continue
      }

      const goldForPurchase = chooseBotGoldCardForPurchase(
        game,
        player,
        currentTile,
        target,
      )
      if (goldForPurchase) {
        playCard(game, bot.id, goldForPurchase.card.instanceId, 'GOLD')
        logGameAction(room, bot.id, 'play_card', {
          cardId: goldForPurchase.card.cardId,
          mode: 'GOLD',
          targetPurchaseCardId: goldForPurchase.purchase.id,
          targetPurchaseCost: goldForPurchase.purchaseCost,
          reason: 'movement_unavailable_prepare_purchase',
        })
        await emitRoom(io, room)
        continue
      }

      const goldCard = chooseBotGoldCard(player, currentTile, target)
      if (goldCard) {
        playCard(game, bot.id, goldCard.instanceId, 'GOLD')
        logGameAction(room, bot.id, 'play_card', {
          cardId: goldCard.cardId,
          mode: 'GOLD',
        })
        await emitRoom(io, room)
        continue
      }
      endTurn(game, bot.id)
      logGameAction(room, bot.id, 'end_turn', {
        reason: game.marketLockedUntilPlayerId
          ? 'market_locked_and_no_other_action'
          : 'no_other_action',
      })
      await emitRoom(io, room)
    }
    fastify.log.error({ roomCode: room.roomCode }, 'Bot action limit reached')
  } finally {
    botRooms.delete(room.roomCode)
  }
}

const scheduleBotTurns = (io: Server, room: RoomRecord): void => {
  setTimeout(() => {
    void runBotTurns(io, room).catch(async (caught: unknown) => {
      const game = room.gameState
      const bot = game
        ? room.players.find(
            (player) => player.id === game.currentPlayerId && player.isBot,
          )
        : undefined
      if (game && bot && game.status === 'ACTIVE' && isGameError(caught)) {
        fastify.log.warn(
          {
            event: 'bot_action_recovered',
            roomCode: room.roomCode,
            playerId: bot.id,
            errorCode: caught.code,
            errorMessage: caught.message,
          },
          'Bot action failed; ending its turn to keep the game moving',
        )
        endTurn(game, bot.id)
        logGameAction(room, bot.id, 'end_turn', {
          reason: 'recovered_from_error',
          errorCode: caught.code,
        })
        await emitRoom(io, room)
        scheduleBotTurns(io, room)
        return
      }
      fastify.log.error(
        { err: caught, roomCode: room.roomCode },
        'Bot turn failed',
      )
    })
  }, 0)
}

const emitSession = (
  socketId: string,
  io: Server,
  session: SessionState,
): void => {
  io.to(socketId).emit(EVENTS.sessionUpdate, session)
}

const sendError = (socketId: string, io: Server, payload: GameError): void => {
  io.to(socketId).emit(EVENTS.gameError, payload)
}

const resolveRoomPlayer = (
  room: RoomRecord,
  playerId: string,
  sessionToken?: string,
  accountId?: string,
): RoomPlayerRecord | undefined =>
  room.players.find(
    (player) =>
      (accountId !== undefined && player.accountId === accountId) ||
      (player.accountId === undefined &&
        player.id === playerId &&
        sessionToken !== undefined &&
        player.sessionTokenHash === hashToken(sessionToken)),
  )

const detachSocketFromRooms = async (
  socketId: string,
  socket: Socket,
  exceptRoomCode?: string,
): Promise<void> => {
  for (const room of roomStore.values()) {
    if (room.roomCode === exceptRoomCode) {
      continue
    }
    const player = room.players.find((entry) => entry.socketId === socketId)
    if (!player) {
      continue
    }
    player.connected = false
    delete player.socketId
    if (room.gameState) {
      const gamePlayer = room.gameState.players.find(
        (entry) => entry.id === player.id,
      )
      if (gamePlayer) {
        gamePlayer.connected = false
      }
    }
    socket.leave(room.roomCode)
    await emitRoom(io, room)
  }
}

const authorizeRoomPlayer = (
  room: RoomRecord,
  socketId: string,
  playerId: string,
): RoomPlayerRecord | undefined =>
  room.players.find(
    (entry) => entry.id === playerId && entry.socketId === socketId,
  )

const fastify = Fastify({ logger: true })
await fastify.register(cors, { origin: true })

fastify.get('/health', async () => ({ ok: true }))

const credentialsSchema = z.object({
  username: z.string().trim().min(3).max(24),
  password: z.string().min(8).max(128),
})

const activeRoomFor = (accountId: string): RoomRecord | undefined =>
  [...roomStore.values()]
    .filter(
      (room) =>
        room.status !== 'FINISHED' &&
        room.players.some((player) => player.accountId === accountId),
    )
    .sort((left, right) => right.updatedAt - left.updatedAt)[0]

const authResponse = (account: AccountRecord, token?: string) => ({
  user: { id: account.id, username: account.username },
  activeRoomCode: activeRoomFor(account.id)?.roomCode,
  ...(token ? { token } : {}),
})

fastify.post('/auth/register', async (request, reply) => {
  const parsed = credentialsSchema.safeParse(request.body)
  if (!parsed.success) {
    return reply.code(400).send({ message: 'Nieprawidłowa nazwa lub hasło.' })
  }
  try {
    const { account, token } = await registerAccount(
      storage,
      parsed.data.username,
      parsed.data.password,
    )
    return authResponse(account, token)
  } catch (caught) {
    if (caught instanceof MongoServerError && caught.code === 11000) {
      return reply
        .code(409)
        .send({ message: 'Ta nazwa gracza jest już zajęta.' })
    }
    throw caught
  }
})

fastify.post('/auth/login', async (request, reply) => {
  const parsed = credentialsSchema.safeParse(request.body)
  if (!parsed.success) {
    return reply.code(400).send({ message: 'Nieprawidłowa nazwa lub hasło.' })
  }
  const result = await loginAccount(
    storage,
    parsed.data.username,
    parsed.data.password,
  )
  if (!result) {
    return reply.code(401).send({ message: 'Nieprawidłowa nazwa lub hasło.' })
  }
  return authResponse(result.account, result.token)
})

fastify.get('/auth/me', async (request, reply) => {
  const token = request.headers.authorization?.replace(/^Bearer\s+/i, '')
  const account = await findAccountByToken(storage, token)
  if (!account) {
    return reply.code(401).send({ message: 'Sesja konta wygasła.' })
  }
  return authResponse(account)
})

fastify.post('/auth/logout', async (request, reply) => {
  const token = request.headers.authorization?.replace(/^Bearer\s+/i, '')
  const account = await findAccountByToken(storage, token)
  if (!account) {
    return reply.code(401).send({ message: 'Sesja konta wygasła.' })
  }
  await storage.accounts.updateOne(
    { id: account.id },
    { $set: { authTokenHash: hashToken(randomUUID()) } },
  )
  return { ok: true }
})

const authenticatedAccount = async (authorization: string | undefined) =>
  findAccountByToken(storage, authorization?.replace(/^Bearer\s+/i, ''))

fastify.get('/custom-maps', async (request, reply) => {
  const account = await authenticatedAccount(request.headers.authorization)
  if (!account) {
    return reply.code(401).send({ message: 'Sesja konta wygasła.' })
  }
  return storage.customMaps
    .find({ ownerId: account.id })
    .sort({ updatedAt: -1 })
    .toArray()
})

fastify.post('/custom-maps', async (request, reply) => {
  const account = await authenticatedAccount(request.headers.authorization)
  if (!account) {
    return reply.code(401).send({ message: 'Sesja konta wygasła.' })
  }
  const parsed = customMapPayloadSchema.safeParse(request.body)
  if (!parsed.success) {
    return reply.code(400).send({ message: parsed.error.message })
  }
  const { petalCount, tiles: parsedTiles, ...mapFields } = parsed.data.map
  const map = normalizeCustomMap({
    ...mapFields,
    ...(petalCount !== undefined ? { petalCount } : {}),
    tiles: parsedTiles.map((tile) => ({
      id: tile.id,
      q: tile.q,
      r: tile.r,
      terrain: tile.terrain,
      difficulty: tile.difficulty,
      isBlocked: tile.isBlocked,
      ...(tile.petalId !== undefined ? { petalId: tile.petalId } : {}),
      ...(tile.specialType !== undefined
        ? { specialType: tile.specialType }
        : {}),
    })),
  })
  if (!map) {
    return reply.code(400).send({
      message: 'Mapa musi mieć co najmniej 4 starty i drogę do portalu.',
    })
  }
  const now = Date.now()
  const customMap = {
    id: randomUUID(),
    ownerId: account.id,
    name: parsed.data.name,
    settings: parsed.data.settings,
    map,
    createdAt: now,
    updatedAt: now,
  }
  await storage.customMaps.insertOne(customMap)
  return reply.code(201).send(customMap)
})

fastify.put('/custom-maps/:id', async (request, reply) => {
  const account = await authenticatedAccount(request.headers.authorization)
  if (!account) {
    return reply.code(401).send({ message: 'Sesja konta wygasła.' })
  }
  const id = z.object({ id: z.string().min(1) }).safeParse(request.params)
  const parsed = customMapPayloadSchema.safeParse(request.body)
  if (!id.success) {
    return reply.code(400).send({ message: 'Nieprawidłowa mapa.' })
  }
  if (!parsed.success) {
    return reply.code(400).send({ message: parsed.error.message })
  }
  const { petalCount, tiles: parsedTiles, ...mapFields } = parsed.data.map
  const map = normalizeCustomMap({
    ...mapFields,
    ...(petalCount !== undefined ? { petalCount } : {}),
    tiles: parsedTiles.map((tile) => ({
      id: tile.id,
      q: tile.q,
      r: tile.r,
      terrain: tile.terrain,
      difficulty: tile.difficulty,
      isBlocked: tile.isBlocked,
      ...(tile.petalId !== undefined ? { petalId: tile.petalId } : {}),
      ...(tile.specialType !== undefined
        ? { specialType: tile.specialType }
        : {}),
    })),
  })
  if (!map) {
    return reply.code(400).send({
      message: 'Mapa musi mieć co najmniej 4 starty i drogę do portalu.',
    })
  }
  const existingMap = await storage.customMaps.findOne({
    id: id.data.id,
    ownerId: account.id,
  })
  if (!existingMap) {
    return reply.code(404).send({ message: 'Nie znaleziono zapisanej mapy.' })
  }
  const updatedMap = {
    ...existingMap,
    name: parsed.data.name,
    settings: parsed.data.settings,
    map,
    updatedAt: Date.now(),
  }
  await storage.customMaps.updateOne(
    { id: id.data.id, ownerId: account.id },
    {
      $set: {
        name: updatedMap.name,
        settings: updatedMap.settings,
        map: updatedMap.map,
        updatedAt: updatedMap.updatedAt,
      },
    },
  )
  return updatedMap
})

fastify.delete('/custom-maps/:id', async (request, reply) => {
  const account = await authenticatedAccount(request.headers.authorization)
  if (!account) {
    return reply.code(401).send({ message: 'Sesja konta wygasła.' })
  }
  const id = z.object({ id: z.string() }).safeParse(request.params)
  if (!id.success)
    return reply.code(400).send({ message: 'Nieprawidłowa mapa.' })
  await storage.customMaps.deleteOne({ id: id.data.id, ownerId: account.id })
  return { ok: true }
})

const io = new Server(fastify.server, {
  cors: {
    origin: '*',
  },
})

io.on('connection', (socket) => {
  socket.on(EVENTS.roomCreate, async (payload: unknown) => {
    const parsed = roomCreateSchema.safeParse(payload)
    if (!parsed.success) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: parsed.error.message,
      })
      return
    }
    const account = await findAccountByToken(storage, parsed.data.authToken)
    if (parsed.data.authToken && !account) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: 'Account session has expired.',
      })
      return
    }
    await detachSocketFromRooms(socket.id, socket)
    let roomCode = buildRoomCode()
    while (roomStore.has(roomCode)) {
      roomCode = buildRoomCode()
    }
    const playerId = account?.id ?? randomUUID()
    const sessionToken = randomUUID()
    const playerName = account?.username ?? parsed.data.playerName
    const customMap = parsed.data.customMapId
      ? await storage.customMaps.findOne({
          id: parsed.data.customMapId,
          ownerId: account?.id ?? '',
        })
      : undefined
    if (parsed.data.customMapId && !customMap) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: 'The selected custom map was not found.',
      })
      return
    }
    const room: RoomRecord = {
      id: randomUUID(),
      roomCode,
      hostPlayerId: playerId,
      players: [
        {
          id: playerId,
          name: playerName,
          color: PLAYER_COLORS[0],
          symbol: PLAYER_SYMBOLS[0],
          sessionTokenHash: hashToken(sessionToken),
          ...(account ? { accountId: account.id } : {}),
          connected: true,
          socketId: socket.id,
        },
      ],
      settings: normalizeLobbyFogSettings({
        ...(customMap?.settings ?? parsed.data.settings),
        allowSharedTiles: parsed.data.settings.allowSharedTiles,
        fogMode: parsed.data.settings.fogMode,
        terrainVisibilityRange: parsed.data.settings.terrainVisibilityRange,
        costVisibilityRange: parsed.data.settings.costVisibilityRange,
        dragonCount: parsed.data.settings.dragonCount,
        difficulty:
          customMap?.settings.difficulty ?? parsed.data.settings.difficulty,
        routeCount: 1,
      }),
      ...(customMap
        ? {
            customMapId: customMap.id,
            customMapName: customMap.name,
            customMap: structuredClone(customMap.map),
          }
        : {}),
      status: 'LOBBY',
      seed: customMap?.settings.seed ?? parsed.data.settings.seed,
      updatedAt: Date.now(),
    }
    roomStore.set(roomCode, room)
    socket.join(roomCode)
    emitSession(socket.id, io, {
      playerId,
      playerName,
      roomCode,
      sessionToken,
    })
    await emitRoom(io, room)
  })

  socket.on(EVENTS.roomJoin, async (payload: unknown) => {
    const parsed = roomJoinSchema.safeParse(payload)
    if (!parsed.success) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: parsed.error.message,
      })
      return
    }
    const account = await findAccountByToken(storage, parsed.data.authToken)
    if (parsed.data.authToken && !account) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: 'Account session has expired.',
      })
      return
    }
    await detachSocketFromRooms(socket.id, socket, parsed.data.roomCode)
    const room = roomStore.get(parsed.data.roomCode)
    if (!room) {
      sendError(socket.id, io, {
        code: 'ROOM_NOT_FOUND',
        message: 'Room was not found.',
      })
      return
    }

    let player = resolveRoomPlayer(
      room,
      parsed.data.playerId ?? '',
      parsed.data.sessionToken,
      account?.id,
    )
    const isNewPlayer = !player
    if (!player) {
      if (room.status !== 'LOBBY') {
        sendError(socket.id, io, {
          code: 'GAME_ALREADY_STARTED',
          message: 'Game already started.',
        })
        return
      }
      if (
        room.players.length >= getMaximumPlayers(room.settings, room.customMap)
      ) {
        sendError(socket.id, io, {
          code: 'ROOM_FULL',
          message: 'This room already has the maximum number of players.',
        })
        return
      }
      const newPlayer: RoomPlayerRecord = {
        id: account?.id ?? randomUUID(),
        name: account?.username ?? parsed.data.playerName,
        color:
          PLAYER_COLORS.find((color) =>
            room.players.every((entry) => entry.color !== color),
          ) ?? PLAYER_COLORS[0],
        symbol: PLAYER_SYMBOLS[room.players.length % PLAYER_SYMBOLS.length]!,
        sessionTokenHash: '',
        ...(account ? { accountId: account.id } : {}),
        connected: true,
        socketId: socket.id,
      }
      room.players.push(newPlayer)
      player = newPlayer
    }

    if (account && !player.accountId) {
      if (
        room.players.some(
          (entry) => entry.id !== player.id && entry.accountId === account.id,
        )
      ) {
        sendError(socket.id, io, {
          code: 'INVALID_ACTION',
          message: 'This account already joined the room.',
        })
        return
      }
      player.accountId = account.id
    }

    const sessionToken =
      account || isNewPlayer
        ? randomUUID()
        : (parsed.data.sessionToken ?? randomUUID())
    player.sessionTokenHash = hashToken(sessionToken)
    player.name = account?.username ?? parsed.data.playerName
    player.connected = true
    player.socketId = socket.id
    if (room.gameState) {
      const gamePlayer = room.gameState.players.find(
        (entry) => entry.id === player.id,
      )
      if (gamePlayer) {
        gamePlayer.connected = true
        gamePlayer.name = player.name
      }
    }
    resetGameStateUpdates(socket)
    socket.join(room.roomCode)
    emitSession(socket.id, io, {
      playerId: player.id,
      playerName: player.name,
      roomCode: room.roomCode,
      sessionToken,
    })
    await emitRoom(io, room)
  })

  socket.on(
    EVENTS.roomLeave,
    async (
      payload: unknown,
      acknowledge?: (result: { ok: boolean }) => void,
    ) => {
      const parsed = roomCodeSchema.safeParse(payload)
      if (!parsed.success) {
        acknowledge?.({ ok: false })
        return
      }
      const room = roomStore.get(parsed.data.roomCode)
      if (!room) {
        acknowledge?.({ ok: false })
        return
      }
      const player = room.players.find(
        (entry) =>
          entry.id === parsed.data.playerId && entry.socketId === socket.id,
      )
      if (!player) {
        acknowledge?.({ ok: false })
        return
      }
      resetGameStateUpdates(socket)
      if (room.status === 'FINISHED') {
        player.connected = false
        delete player.socketId
        socket.leave(room.roomCode)
        await emitRoom(io, room)
        acknowledge?.({ ok: true })
        return
      }
      room.players = room.players.filter(
        (player) => player.id !== parsed.data.playerId,
      )
      if (room.gameState) {
        removePlayer(room.gameState, parsed.data.playerId)
        if (room.gameState.status === 'FINISHED') {
          room.status = 'FINISHED'
        }
      }
      socket.leave(room.roomCode)
      if (room.players.length === 0) {
        roomStore.delete(room.roomCode)
        await storage.deleteRoom(room.roomCode)
        acknowledge?.({ ok: true })
        return
      }
      if (room.hostPlayerId === parsed.data.playerId) {
        room.hostPlayerId = room.players[0]!.id
      }
      await emitRoom(io, room)
      acknowledge?.({ ok: true })
    },
  )

  socket.on(EVENTS.roomUpdateSettings, async (payload: unknown) => {
    const parsed = roomUpdateSettingsSchema.safeParse(payload)
    if (!parsed.success) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: parsed.error.message,
      })
      return
    }
    const room = roomStore.get(parsed.data.roomCode)
    if (!room) {
      sendError(socket.id, io, {
        code: 'ROOM_NOT_FOUND',
        message: 'Room was not found.',
      })
      return
    }
    if (!authorizeRoomPlayer(room, socket.id, parsed.data.playerId)) {
      sendError(socket.id, io, {
        code: 'PLAYER_NOT_FOUND',
        message: 'Socket is not authorized for this player.',
      })
      return
    }
    if (room.status !== 'LOBBY' || room.gameState) {
      sendError(socket.id, io, {
        code: 'GAME_ALREADY_STARTED',
        message: 'Cannot update settings after the game has started.',
      })
      return
    }
    if (room.hostPlayerId !== parsed.data.playerId) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: 'Only the host can update settings.',
      })
      return
    }
    const nextSettings = normalizeLobbyFogSettings({
      ...parsed.data.settings,
      dragonCount: parsed.data.settings.dragonCount ?? 0,
      difficulty: parsed.data.settings.difficulty,
      routeCount: 1,
    })
    if (room.players.length > getMaximumPlayers(nextSettings, room.customMap)) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: 'The selected map has fewer starting positions than players.',
      })
      return
    }
    room.settings = nextSettings
    room.seed = parsed.data.settings.seed
    await emitRoom(io, room)
  })

  socket.on(EVENTS.roomUpdateMap, async (payload: unknown) => {
    const parsed = roomUpdateMapSchema.safeParse(payload)
    if (!parsed.success) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: parsed.error.message,
      })
      return
    }
    const room = roomStore.get(parsed.data.roomCode)
    if (!room) {
      sendError(socket.id, io, {
        code: 'ROOM_NOT_FOUND',
        message: 'Room was not found.',
      })
      return
    }
    if (!authorizeRoomPlayer(room, socket.id, parsed.data.playerId)) {
      sendError(socket.id, io, {
        code: 'PLAYER_NOT_FOUND',
        message: 'Socket is not authorized for this player.',
      })
      return
    }
    if (room.status !== 'LOBBY' || room.gameState) {
      sendError(socket.id, io, {
        code: 'GAME_ALREADY_STARTED',
        message: 'Cannot change the map after the game has started.',
      })
      return
    }
    if (room.hostPlayerId !== parsed.data.playerId) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: 'Only the host can select a map.',
      })
      return
    }

    const player = room.players.find(({ id }) => id === parsed.data.playerId)
    const customMap = parsed.data.customMapId
      ? await storage.customMaps.findOne({
          id: parsed.data.customMapId,
          ownerId: player?.accountId ?? '',
        })
      : undefined
    if (parsed.data.customMapId && !customMap) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: 'The selected custom map was not found.',
      })
      return
    }

    if (
      room.players.length > getMaximumPlayers(room.settings, customMap?.map)
    ) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: 'The selected map has fewer starting positions than players.',
      })
      return
    }

    if (customMap) {
      room.settings = normalizeLobbyFogSettings({
        ...customMap.settings,
        allowSharedTiles: room.settings.allowSharedTiles,
        fogMode: room.settings.fogMode,
        terrainVisibilityRange: room.settings.terrainVisibilityRange ?? 4,
        costVisibilityRange: room.settings.costVisibilityRange ?? 2,
        dragonCount: room.settings.dragonCount ?? 0,
        difficulty: customMap.settings.difficulty,
        routeCount: 1,
      })
      room.seed = customMap.settings.seed
      room.customMapId = customMap.id
      room.customMapName = customMap.name
      room.customMap = structuredClone(customMap.map)
    } else {
      delete room.customMapId
      delete room.customMapName
      delete room.customMap
      room.settings = {
        ...room.settings,
        seed: `PATH-${Math.floor(Math.random() * 100000)}`,
      }
      room.seed = room.settings.seed
    }
    await emitRoom(io, room)
  })

  socket.on(EVENTS.roomUpdateAppearance, async (payload: unknown) => {
    const parsed = roomUpdateAppearanceSchema.safeParse(payload)
    if (!parsed.success) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: parsed.error.message,
      })
      return
    }
    const room = roomStore.get(parsed.data.roomCode)
    if (!room || room.status !== 'LOBBY') {
      sendError(socket.id, io, {
        code: 'ROOM_NOT_FOUND',
        message: 'The waiting room is no longer available.',
      })
      return
    }
    if (!authorizeRoomPlayer(room, socket.id, parsed.data.playerId)) {
      sendError(socket.id, io, {
        code: 'PLAYER_NOT_FOUND',
        message: 'Socket is not authorized for this player.',
      })
      return
    }
    if (
      room.players.some(
        (player) =>
          player.id !== parsed.data.playerId &&
          player.color === parsed.data.color,
      )
    ) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: 'This color is already taken.',
      })
      return
    }
    const player = room.players.find(
      (entry) => entry.id === parsed.data.playerId,
    )!
    player.color = parsed.data.color
    player.symbol = parsed.data.symbol
    await emitRoom(io, room)
  })

  socket.on(EVENTS.roomUpdatePlayerName, async (payload: unknown) => {
    const parsed = roomUpdatePlayerNameSchema.safeParse(payload)
    if (!parsed.success) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: parsed.error.message,
      })
      return
    }
    const room = roomStore.get(parsed.data.roomCode)
    if (!room || room.status !== 'LOBBY') {
      sendError(socket.id, io, {
        code: 'ROOM_NOT_FOUND',
        message: 'The waiting room is no longer available.',
      })
      return
    }
    if (!authorizeRoomPlayer(room, socket.id, parsed.data.playerId)) {
      sendError(socket.id, io, {
        code: 'PLAYER_NOT_FOUND',
        message: 'Socket is not authorized for this player.',
      })
      return
    }
    const player = room.players.find(
      (entry) => entry.id === parsed.data.playerId,
    )!
    player.name = parsed.data.playerName
    await emitRoom(io, room)
  })

  socket.on(EVENTS.roomReorderPlayers, async (payload: unknown) => {
    const parsed = roomReorderPlayersSchema.safeParse(payload)
    if (!parsed.success) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: parsed.error.message,
      })
      return
    }
    const room = roomStore.get(parsed.data.roomCode)
    if (!room || room.status !== 'LOBBY' || room.gameState) {
      sendError(socket.id, io, {
        code: 'ROOM_NOT_FOUND',
        message: 'The waiting room is no longer available.',
      })
      return
    }
    if (
      !authorizeRoomPlayer(room, socket.id, parsed.data.playerId) ||
      room.hostPlayerId !== parsed.data.playerId
    ) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: 'Only the host can change the player order.',
      })
      return
    }
    const orderedIds = parsed.data.orderedPlayerIds
    if (
      new Set(orderedIds).size !== room.players.length ||
      orderedIds.length !== room.players.length ||
      room.players.some((player) => !orderedIds.includes(player.id))
    ) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: 'The player order must contain every player exactly once.',
      })
      return
    }
    const playersById = new Map(
      room.players.map((player) => [player.id, player]),
    )
    room.players = orderedIds.map((id) => playersById.get(id)!)
    await emitRoom(io, room)
  })

  socket.on(EVENTS.roomAddBot, async (payload: unknown) => {
    const parsed = roomBotSchema.safeParse(payload)
    if (!parsed.success) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: parsed.error.message,
      })
      return
    }
    const room = roomStore.get(parsed.data.roomCode)
    if (!room || room.status !== 'LOBBY' || room.gameState) {
      sendError(socket.id, io, {
        code: 'ROOM_NOT_FOUND',
        message: 'The waiting room is no longer available.',
      })
      return
    }
    if (
      !authorizeRoomPlayer(room, socket.id, parsed.data.playerId) ||
      room.hostPlayerId !== parsed.data.playerId
    ) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: 'Only the host can add bots.',
      })
      return
    }
    if (
      room.players.length >= getMaximumPlayers(room.settings, room.customMap)
    ) {
      sendError(socket.id, io, {
        code: 'ROOM_FULL',
        message: 'This room already has the maximum number of players.',
      })
      return
    }
    const botNumber = room.players.filter((player) => player.isBot).length + 1
    const color =
      PLAYER_COLORS.find((candidate) =>
        room.players.every((player) => player.color !== candidate),
      ) ?? PLAYER_COLORS[room.players.length % PLAYER_COLORS.length]!
    room.players.push({
      id: `bot-${randomUUID()}`,
      name: `Bot ${botNumber}`,
      isBot: true,
      color,
      symbol: PLAYER_SYMBOLS[room.players.length % PLAYER_SYMBOLS.length]!,
      sessionTokenHash: '',
      connected: true,
    })
    await emitRoom(io, room)
  })

  socket.on(EVENTS.roomRemoveBot, async (payload: unknown) => {
    const parsed = roomBotSchema.safeParse(payload)
    if (!parsed.success || !parsed.data.botId) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: parsed.success ? 'Bot id is required.' : parsed.error.message,
      })
      return
    }
    const room = roomStore.get(parsed.data.roomCode)
    if (!room || room.status !== 'LOBBY' || room.gameState) {
      sendError(socket.id, io, {
        code: 'ROOM_NOT_FOUND',
        message: 'The waiting room is no longer available.',
      })
      return
    }
    if (
      !authorizeRoomPlayer(room, socket.id, parsed.data.playerId) ||
      room.hostPlayerId !== parsed.data.playerId
    ) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: 'Only the host can remove bots.',
      })
      return
    }
    const bot = room.players.find(
      (player) => player.id === parsed.data.botId && player.isBot,
    )
    if (!bot) {
      sendError(socket.id, io, {
        code: 'PLAYER_NOT_FOUND',
        message: 'Bot was not found.',
      })
      return
    }
    room.players = room.players.filter((player) => player !== bot)
    await emitRoom(io, room)
  })

  socket.on(EVENTS.gameStart, async (payload: unknown) => {
    const parsed = roomCodeSchema.safeParse(payload)
    if (!parsed.success) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: parsed.error.message,
      })
      return
    }
    const room = roomStore.get(parsed.data.roomCode)
    if (!room) {
      sendError(socket.id, io, {
        code: 'ROOM_NOT_FOUND',
        message: 'Room was not found.',
      })
      return
    }
    if (!authorizeRoomPlayer(room, socket.id, parsed.data.playerId)) {
      sendError(socket.id, io, {
        code: 'PLAYER_NOT_FOUND',
        message: 'Socket is not authorized for this player.',
      })
      return
    }
    if (room.hostPlayerId !== parsed.data.playerId) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: 'Only the host can start the game.',
      })
      return
    }
    if (room.status !== 'LOBBY' || room.gameState) {
      sendError(socket.id, io, {
        code: 'GAME_ALREADY_STARTED',
        message: 'This room has already started a game.',
      })
      return
    }
    if (
      room.players.length > getMaximumPlayers(room.settings, room.customMap)
    ) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: 'The selected map has fewer starting positions than players.',
      })
      return
    }
    room.settings = { ...room.settings, routeCount: 1 }
    room.gameState = createGameState(
      room.roomCode,
      room.settings,
      room.players.map((player) => ({
        id: player.id,
        name: player.name,
        ...(player.isBot ? { isBot: true } : {}),
        ...(player.color ? { color: player.color } : {}),
        ...(player.symbol ? { symbol: player.symbol } : {}),
      })),
      room.customMap,
    )
    room.status = 'IN_GAME'
    logGameAction(room, parsed.data.playerId, 'start_game', {
      players: room.players.map((player) => ({
        id: player.id,
        name: player.name,
        isBot: player.isBot === true,
      })),
      seed: room.settings.seed,
    })
    await emitRoom(io, room)
    scheduleBotTurns(io, room)
  })

  socket.on(EVENTS.gameChooseStart, async (payload: unknown) => {
    const parsed = chooseStartSchema.safeParse(payload)
    if (!parsed.success) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: parsed.error.message,
      })
      return
    }
    const room = roomStore.get(parsed.data.roomCode)
    if (!room?.gameState) {
      sendError(socket.id, io, {
        code: 'GAME_NOT_STARTED',
        message: 'Game has not started.',
      })
      return
    }
    if (!authorizeRoomPlayer(room, socket.id, parsed.data.playerId)) {
      sendError(socket.id, io, {
        code: 'PLAYER_NOT_FOUND',
        message: 'Socket is not authorized for this player.',
      })
      return
    }
    try {
      chooseStart(room.gameState, parsed.data.playerId, parsed.data.hexId)
      logGameAction(room, parsed.data.playerId, 'choose_start', {
        hexId: parsed.data.hexId,
      })
      await emitRoom(io, room)
      scheduleBotTurns(io, room)
    } catch (caught) {
      sendError(socket.id, io, caught as GameError)
    }
  })

  socket.on(
    EVENTS.gameDevAddCard,
    async (
      payload: unknown,
      ack?: (
        result:
          | { ok: true; cardId: string; name: string }
          | { ok: false; message: string },
      ) => void,
    ) => {
      if (!devToolsEnabled(process.env)) {
        ack?.({ ok: false, message: 'Narzędzia testowe wymagają npm run dev.' })
        return
      }
      const parsed = devAddCardSchema.safeParse(payload)
      if (!parsed.success) {
        ack?.({ ok: false, message: 'Nieprawidłowe dane karty lub gracza.' })
        return
      }
      const { roomCode, playerId, cardId } = parsed.data
      const room = roomStore.get(roomCode)
      if (!room?.gameState || !authorizeRoomPlayer(room, socket.id, playerId)) {
        ack?.({
          ok: false,
          message: 'Brak aktywnej gry lub dostępu do gracza.',
        })
        return
      }
      try {
        const card = addDevCard(room.gameState, playerId, cardId)
        logGameAction(room, playerId, 'dev_add_card', { cardId })
        await emitRoom(io, room)
        ack?.({ ok: true, cardId, name: card.name })
      } catch (error) {
        ack?.({
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : 'Nie udało się dodać karty.',
        })
      }
    },
  )

  socket.on(EVENTS.gamePlayCard, async (payload: unknown) => {
    const parsed = playCardSchema.safeParse(payload)
    if (!parsed.success) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: parsed.error.message,
      })
      return
    }
    const room = roomStore.get(parsed.data.roomCode)
    if (!room?.gameState) {
      sendError(socket.id, io, {
        code: 'GAME_NOT_STARTED',
        message: 'Game has not started.',
      })
      return
    }
    try {
      if (!authorizeRoomPlayer(room, socket.id, parsed.data.playerId)) {
        sendError(socket.id, io, {
          code: 'PLAYER_NOT_FOUND',
          message: 'Socket is not authorized for this player.',
        })
        return
      }
      playCard(
        room.gameState,
        parsed.data.playerId,
        parsed.data.cardInstanceId,
        parsed.data.mode,
        parsed.data.sacrifice,
      )
      logGameAction(room, parsed.data.playerId, 'play_card', {
        cardInstanceId: parsed.data.cardInstanceId,
        cardId: room.gameState.roundPlayedCards.at(-1)?.cardId,
        mode: parsed.data.mode,
        sacrifice: parsed.data.sacrifice,
      })
      await emitRoom(io, room)
      scheduleBotTurns(io, room)
    } catch (caught) {
      sendError(socket.id, io, caught as GameError)
    }
  })

  socket.on(EVENTS.gameUndoCardPlay, async (payload: unknown) => {
    const parsed = roomCodeSchema.safeParse(payload)
    if (!parsed.success) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: parsed.error.message,
      })
      return
    }
    const room = roomStore.get(parsed.data.roomCode)
    if (!room?.gameState) {
      sendError(socket.id, io, {
        code: 'GAME_NOT_STARTED',
        message: 'Game has not started.',
      })
      return
    }
    try {
      if (!authorizeRoomPlayer(room, socket.id, parsed.data.playerId)) {
        sendError(socket.id, io, {
          code: 'PLAYER_NOT_FOUND',
          message: 'Socket is not authorized for this player.',
        })
        return
      }
      undoCardPlay(room.gameState, parsed.data.playerId)
      logGameAction(room, parsed.data.playerId, 'undo_card_play')
      await emitRoom(io, room)
    } catch (caught) {
      sendError(socket.id, io, caught as GameError)
    }
  })

  socket.on(EVENTS.gameUseActionCard, async (payload: unknown) => {
    const parsed = useActionCardSchema.safeParse(payload)
    if (!parsed.success) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: parsed.error.message,
      })
      return
    }
    const room = roomStore.get(parsed.data.roomCode)
    if (!room?.gameState) {
      sendError(socket.id, io, {
        code: 'GAME_NOT_STARTED',
        message: 'Game has not started.',
      })
      return
    }
    try {
      if (!authorizeRoomPlayer(room, socket.id, parsed.data.playerId)) {
        sendError(socket.id, io, {
          code: 'PLAYER_NOT_FOUND',
          message: 'Socket is not authorized for this player.',
        })
        return
      }
      activateActionCard(
        room.gameState,
        parsed.data.playerId,
        parsed.data.cardInstanceId,
        parsed.data.targetPlayerId,
        parsed.data.targetHexId,
      )
      logGameAction(room, parsed.data.playerId, 'use_action_card', {
        cardInstanceId: parsed.data.cardInstanceId,
        targetPlayerId: parsed.data.targetPlayerId,
      })
      await emitRoom(io, room)
      scheduleBotTurns(io, room)
    } catch (caught) {
      sendError(socket.id, io, caught as GameError)
    }
  })

  socket.on(EVENTS.gameDiscardCard, async (payload: unknown) => {
    const parsed = discardCardSchema.safeParse(payload)
    if (!parsed.success) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: parsed.error.message,
      })
      return
    }
    const room = roomStore.get(parsed.data.roomCode)
    if (!room?.gameState) {
      sendError(socket.id, io, {
        code: 'GAME_NOT_STARTED',
        message: 'Game has not started.',
      })
      return
    }
    try {
      if (!authorizeRoomPlayer(room, socket.id, parsed.data.playerId)) {
        sendError(socket.id, io, {
          code: 'PLAYER_NOT_FOUND',
          message: 'Socket is not authorized for this player.',
        })
        return
      }
      discardCard(
        room.gameState,
        parsed.data.playerId,
        parsed.data.cardInstanceId,
      )
      logGameAction(room, parsed.data.playerId, 'discard_card', {
        cardInstanceId: parsed.data.cardInstanceId,
      })
      await emitRoom(io, room)
      scheduleBotTurns(io, room)
    } catch (caught) {
      sendError(socket.id, io, caught as GameError)
    }
  })

  socket.on(
    EVENTS.gameMove,
    async (
      payload: unknown,
      acknowledge?: (result: { ok: boolean }) => void,
    ) => {
      const parsed = movePlayerSchema.safeParse(payload)
      if (!parsed.success) {
        sendError(socket.id, io, {
          code: 'INVALID_ACTION',
          message: parsed.error.message,
        })
        acknowledge?.({ ok: false })
        return
      }
      const room = roomStore.get(parsed.data.roomCode)
      if (!room?.gameState) {
        sendError(socket.id, io, {
          code: 'GAME_NOT_STARTED',
          message: 'Game has not started.',
        })
        acknowledge?.({ ok: false })
        return
      }
      try {
        if (!authorizeRoomPlayer(room, socket.id, parsed.data.playerId)) {
          sendError(socket.id, io, {
            code: 'PLAYER_NOT_FOUND',
            message: 'Socket is not authorized for this player.',
          })
          acknowledge?.({ ok: false })
          return
        }
        movePlayer(
          room.gameState,
          parsed.data.playerId,
          parsed.data.targetHexId,
          parsed.data.anyMovementSpent,
        )
        const targetTile = room.gameState.map.tiles.find(
          (tile) => tile.id === parsed.data.targetHexId,
        )
        logGameAction(room, parsed.data.playerId, 'move', {
          targetHexId: parsed.data.targetHexId,
          terrain: targetTile?.terrain,
          difficulty: targetTile?.difficulty,
          tokenCount:
            room.gameState.players.find(
              (player) => player.id === parsed.data.playerId,
            )?.tokens?.length ?? 0,
        })
        if (room.gameState.status === 'FINISHED') {
          room.status = 'FINISHED'
        }
        await emitRoom(io, room)
        scheduleBotTurns(io, room)
        acknowledge?.({ ok: true })
      } catch (caught) {
        sendError(socket.id, io, caught as GameError)
        acknowledge?.({ ok: false })
      }
    },
  )

  socket.on(
    EVENTS.gameMoveDragon,
    async (
      payload: unknown,
      acknowledge?: (result: { ok: boolean }) => void,
    ) => {
      const parsed = moveDragonSchema.safeParse(payload)
      if (!parsed.success) {
        sendError(socket.id, io, {
          code: 'INVALID_ACTION',
          message: parsed.error.message,
        })
        acknowledge?.({ ok: false })
        return
      }
      const room = roomStore.get(parsed.data.roomCode)
      if (!room?.gameState) {
        sendError(socket.id, io, {
          code: 'GAME_NOT_STARTED',
          message: 'Game has not started.',
        })
        acknowledge?.({ ok: false })
        return
      }
      try {
        if (!authorizeRoomPlayer(room, socket.id, parsed.data.playerId)) {
          sendError(socket.id, io, {
            code: 'PLAYER_NOT_FOUND',
            message: 'Socket is not authorized for this player.',
          })
          acknowledge?.({ ok: false })
          return
        }
        moveDragon(
          room.gameState,
          parsed.data.playerId,
          parsed.data.dragonId,
          parsed.data.targetHexId,
        )
        logGameAction(room, parsed.data.playerId, 'move_dragon', {
          dragonId: parsed.data.dragonId,
          targetHexId: parsed.data.targetHexId,
        })
        await emitRoom(io, room)
        scheduleBotTurns(io, room)
        acknowledge?.({ ok: true })
      } catch (caught) {
        sendError(socket.id, io, caught as GameError)
        acknowledge?.({ ok: false })
      }
    },
  )

  socket.on(EVENTS.gameBuyCard, async (payload: unknown) => {
    const parsed = buyCardSchema.safeParse(payload)
    if (!parsed.success) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: parsed.error.message,
      })
      return
    }
    const room = roomStore.get(parsed.data.roomCode)
    if (!room?.gameState) {
      sendError(socket.id, io, {
        code: 'GAME_NOT_STARTED',
        message: 'Game has not started.',
      })
      return
    }
    try {
      if (!authorizeRoomPlayer(room, socket.id, parsed.data.playerId)) {
        sendError(socket.id, io, {
          code: 'PLAYER_NOT_FOUND',
          message: 'Socket is not authorized for this player.',
        })
        return
      }
      buyCard(room.gameState, parsed.data.playerId, parsed.data.cardId)
      logGameAction(room, parsed.data.playerId, 'buy_card', {
        cardId: parsed.data.cardId,
        purchaseCost: CARD_BY_ID[parsed.data.cardId]?.purchaseCost,
      })
      await emitRoom(io, room)
      scheduleBotTurns(io, room)
    } catch (caught) {
      sendError(socket.id, io, caught as GameError)
    }
  })

  socket.on(EVENTS.gameChooseCampReward, async (payload: unknown) => {
    const parsed = chooseCampRewardSchema.safeParse(payload)
    if (!parsed.success) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: parsed.error.message,
      })
      return
    }
    const room = roomStore.get(parsed.data.roomCode)
    if (!room?.gameState) {
      sendError(socket.id, io, {
        code: 'GAME_NOT_STARTED',
        message: 'Game has not started.',
      })
      return
    }
    try {
      if (!authorizeRoomPlayer(room, socket.id, parsed.data.playerId)) {
        sendError(socket.id, io, {
          code: 'PLAYER_NOT_FOUND',
          message: 'Socket is not authorized for this player.',
        })
        return
      }
      chooseCampReward(
        room.gameState,
        parsed.data.playerId,
        parsed.data.tokenType as TokenType,
      )
      logGameAction(room, parsed.data.playerId, 'choose_camp_reward', {
        tokenType: parsed.data.tokenType,
      })
      await emitRoom(io, room)
      scheduleBotTurns(io, room)
    } catch (caught) {
      sendError(socket.id, io, caught as GameError)
    }
  })

  socket.on(EVENTS.gameUseToken, async (payload: unknown) => {
    const parsed = useTokenSchema.safeParse(payload)
    if (!parsed.success) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: parsed.error.message,
      })
      return
    }
    const room = roomStore.get(parsed.data.roomCode)
    if (!room?.gameState) {
      sendError(socket.id, io, {
        code: 'GAME_NOT_STARTED',
        message: 'Game has not started.',
      })
      return
    }
    try {
      if (!authorizeRoomPlayer(room, socket.id, parsed.data.playerId)) {
        sendError(socket.id, io, {
          code: 'PLAYER_NOT_FOUND',
          message: 'Socket is not authorized for this player.',
        })
        return
      }
      activateToken(
        room.gameState,
        parsed.data.playerId,
        parsed.data.tokenInstanceId,
        parsed.data.targetPlayerId,
      )
      logGameAction(room, parsed.data.playerId, 'use_token', {
        tokenInstanceId: parsed.data.tokenInstanceId,
        targetPlayerId: parsed.data.targetPlayerId,
      })
      await emitRoom(io, room)
      scheduleBotTurns(io, room)
    } catch (caught) {
      sendError(socket.id, io, caught as GameError)
    }
  })

  socket.on(EVENTS.gameEndTurn, async (payload: unknown) => {
    const parsed = roomCodeSchema.safeParse(payload)
    if (!parsed.success) {
      sendError(socket.id, io, {
        code: 'INVALID_ACTION',
        message: parsed.error.message,
      })
      return
    }
    const room = roomStore.get(parsed.data.roomCode)
    if (!room?.gameState) {
      sendError(socket.id, io, {
        code: 'GAME_NOT_STARTED',
        message: 'Game has not started.',
      })
      return
    }
    try {
      if (!authorizeRoomPlayer(room, socket.id, parsed.data.playerId)) {
        sendError(socket.id, io, {
          code: 'PLAYER_NOT_FOUND',
          message: 'Socket is not authorized for this player.',
        })
        return
      }
      endTurn(room.gameState, parsed.data.playerId)
      logGameAction(room, parsed.data.playerId, 'end_turn', {
        nextPlayerId: room.gameState.currentPlayerId,
      })
      await emitRoom(io, room)
      scheduleBotTurns(io, room)
    } catch (caught) {
      sendError(socket.id, io, caught as GameError)
    }
  })

  socket.on(EVENTS.gameSync, (payload: unknown) => {
    const parsed = roomCodeSchema.safeParse(payload)
    if (!parsed.success) return
    const room = roomStore.get(parsed.data.roomCode)
    if (
      !room?.gameState ||
      !authorizeRoomPlayer(room, socket.id, parsed.data.playerId)
    )
      return
    sendGameStateUpdate(
      socket,
      serializePublicGameState(room.gameState, parsed.data.playerId),
      true,
    )
  })

  socket.on('disconnect', async () => {
    resetGameStateUpdates(socket)
    for (const room of roomStore.values()) {
      const player = room.players.find((entry) => entry.socketId === socket.id)
      if (!player) {
        continue
      }
      player.connected = false
      delete player.socketId
      if (room.gameState) {
        const gamePlayer = room.gameState.players.find(
          (entry) => entry.id === player.id,
        )
        if (gamePlayer) {
          gamePlayer.connected = false
        }
      }
      await emitRoom(io, room)
    }
  })
})

const port = Number(process.env.PORT ?? 3000)
await fastify.listen({ port, host: '0.0.0.0' })
