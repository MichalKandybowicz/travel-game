import { IconButton } from '../components/IconButton.js'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { defaultSettings, useGameStore } from '../store.js'
import { errorLabels, mapShapeLabels, difficultyLabels } from '../labels.js'
import { MapShapePreview } from '../components/MapShapePreview.js'
import { PlayerBadge } from '../components/PlayerBadge.js'
import { PlayerSymbol } from '../components/PlayerSymbol.js'
import {
  PLAYER_COLORS,
  PLAYER_SYMBOLS,
  getMaximumPlayers,
  MAP_SHAPES,
  getMinimumPetalCount,
  GAME_DIFFICULTIES,
  type MapShape,
  type CustomMap,
  type GameDifficulty,
} from '@shared'
import { loadCustomMaps } from '../customMaps.js'
import {
  playerColor,
  playerSymbol,
  playerSymbolLabels,
} from '../playerColors.js'

const randomSeed = (): string => `PATH-${Math.floor(Math.random() * 100000)}`

export function RoomPage() {
  const navigate = useNavigate()
  const { roomCode = '' } = useParams()
  const room = useGameStore((state) => state.room)
  const game = useGameStore((state) => state.game)
  const session = useGameStore((state) => state.session)
  const account = useGameStore((state) => state.account)
  const error = useGameStore((state) => state.error)
  const reconnect = useGameStore((state) => state.reconnectToRoom)
  const leaveRoom = useGameStore((state) => state.leaveRoom)
  const startGame = useGameStore((state) => state.startGame)
  const updateSettings = useGameStore((state) => state.updateSettings)
  const updateMap = useGameStore((state) => state.updateMap)
  const updateAppearance = useGameStore((state) => state.updateAppearance)
  const updatePlayerName = useGameStore((state) => state.updatePlayerName)
  const reorderPlayers = useGameStore((state) => state.reorderPlayers)
  const addBot = useGameStore((state) => state.addBot)
  const removeBot = useGameStore((state) => state.removeBot)
  const [leaving, setLeaving] = useState(false)
  const [copied, setCopied] = useState(false)
  const [customMapsState, setCustomMapsState] = useState<{
    accountId: string
    maps: CustomMap[]
  }>({ accountId: '', maps: [] })

  useEffect(() => {
    if (!account) return
    const accountId = account.id
    void loadCustomMaps(account.token)
      .then((maps) => setCustomMapsState({ accountId, maps }))
      .catch(() => setCustomMapsState({ accountId, maps: [] }))
  }, [account])

  useEffect(() => {
    if (
      !room &&
      (session?.roomCode === roomCode || account?.activeRoomCode === roomCode)
    ) {
      reconnect(roomCode)
    }
  }, [account?.activeRoomCode, reconnect, room, roomCode, session?.roomCode])

  useEffect(() => {
    if (game && roomCode === game.roomCode) {
      navigate(`/game/${roomCode}`)
    }
  }, [game, navigate, roomCode])

  const isHost = session?.playerId === room?.hostPlayerId
  const settings = room?.settings ?? defaultSettings
  const customMaps =
    customMapsState.accountId === account?.id ? customMapsState.maps : []
  const playerCount = room?.players.length ?? 0
  const maximumPlayers = getMaximumPlayers(settings, room?.customMap)
  const myIndex =
    room?.players.findIndex((player) => player.id === session?.playerId) ?? -1
  const me = myIndex >= 0 ? room?.players[myIndex] : undefined
  const myColor = playerColor(Math.max(0, myIndex), me?.color)
  const mySymbol = playerSymbol(Math.max(0, myIndex), me?.symbol)

  const canStart = useMemo(
    () => Boolean(isHost && playerCount >= 2 && playerCount <= maximumPlayers),
    [isHost, playerCount, maximumPlayers],
  )
  const movePlayerInOrder = (index: number, offset: -1 | 1) => {
    if (!room || !isHost) return
    const targetIndex = index + offset
    if (targetIndex < 0 || targetIndex >= room.players.length) return
    const orderedPlayerIds = room.players.map((player) => player.id)
    const [movedPlayerId] = orderedPlayerIds.splice(index, 1)
    if (!movedPlayerId) return
    orderedPlayerIds.splice(targetIndex, 0, movedPlayerId)
    reorderPlayers(orderedPlayerIds)
  }

  return (
    <main className="page shell journey-page lobby-page">
      <nav className="journey-nav" aria-label="Nawigacja">
        <span className="home-brand">
          <span className="home-brand-mark" aria-hidden="true">
            ⬡
          </span>
          <span>
            TRAVEL<span className="home-brand-accent">GAME</span>
          </span>
        </span>
        <span className="journey-nav-label">Przygotowanie rytuału</span>
      </nav>
      <header className="journey-header lobby-header">
        <div>
          <span className="home-eyebrow">PORTAL WKRÓTCE SIĘ OTWORZY</span>
          <h1>Poczekalnia</h1>
          <p>
            Zaproszenie jest gotowe. Zbierz graczy i ustalcie, jak będzie
            wyglądać mapa.
          </p>
        </div>
        <div className="lobby-header-actions">
          <div className="room-code-badge">
            <small>KOD POKOJU</small>
            <strong>{room?.roomCode ?? roomCode}</strong>
          </div>
          <button
            type="button"
            disabled={!room}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(
                  `${window.location.origin}/join?code=${roomCode}`,
                )
                setCopied(true)
              } catch {
                setCopied(false)
              }
            }}
          >
            {copied ? 'Skopiowano' : 'Kopiuj link'}
          </button>
          {isHost && (
            <button
              type="button"
              className="primary-button lobby-header-start"
              disabled={!canStart}
              onClick={startGame}
            >
              Rozpocznij grę
            </button>
          )}
          <button
            type="button"
            className="lobby-leave-button"
            disabled={leaving || session?.roomCode !== roomCode}
            onClick={async () => {
              setLeaving(true)
              if (await leaveRoom()) {
                navigate('/')
              } else {
                setLeaving(false)
              }
            }}
          >
            {leaving ? 'Opuszczanie…' : 'Opuść pokój'}
          </button>
        </div>
      </header>
      {error && (
        <div className="error-banner" role="alert">
          {errorLabels[error.code] ?? error.message}
        </div>
      )}
      <div className="layout lobby-layout">
        <section className="panel lobby-settings-panel lobby-game-settings-panel">
          <div className="panel-header">
            <div>
              <small className="panel-kicker">ZASADY WYPRAWY</small>
              <h2>Ustawienia gry</h2>
              <p>Wspólne zasady ruchu i widoczności dla wszystkich graczy.</p>
            </div>
          </div>
          <div className="form-grid compact-grid">
            <label className="checkbox-field">
              Przenikanie graczy
              <input
                type="checkbox"
                checked={settings.allowSharedTiles}
                disabled={!isHost}
                onChange={(event) =>
                  updateSettings({
                    ...settings,
                    allowSharedTiles: event.target.checked,
                  })
                }
              />
              Włącz
            </label>
            <label className="checkbox-field">
              Mgła wojny
              <input
                type="checkbox"
                checked={settings.fogMode !== 'NONE'}
                disabled={!isHost}
                onChange={(event) =>
                  updateSettings({
                    ...settings,
                    fogMode: event.target.checked ? 'RANGE' : 'NONE',
                  })
                }
              />
              Włącz
            </label>
            {settings.fogMode !== 'NONE' && (
              <>
                <label>
                  Widoczność typu pola
                  <select
                    value={settings.terrainVisibilityRange ?? 4}
                    disabled={!isHost}
                    onChange={(event) =>
                      updateSettings({
                        ...settings,
                        terrainVisibilityRange:
                          event.target.value === 'ALL'
                            ? 'ALL'
                            : Number(event.target.value),
                      })
                    }
                  >
                    {[2, 3, 4, 5, 6].map((distance) => (
                      <option key={distance} value={distance}>
                        {distance} heksy
                      </option>
                    ))}
                    <option value="ALL">Cała plansza</option>
                  </select>
                </label>
                <label>
                  Widoczność kosztu wejścia
                  <select
                    value={settings.costVisibilityRange ?? 2}
                    disabled={!isHost}
                    onChange={(event) =>
                      updateSettings({
                        ...settings,
                        costVisibilityRange:
                          event.target.value === 'ALL'
                            ? 'ALL'
                            : Number(event.target.value),
                      })
                    }
                  >
                    {[1, 2, 3, 4].map((distance) => (
                      <option key={distance} value={distance}>
                        {distance} {distance === 1 ? 'heks' : 'heksy'}
                      </option>
                    ))}
                    <option value="ALL">Cała plansza</option>
                  </select>
                </label>
                <p className="visibility-hint">
                  Nieznane pola są szare i oznaczone „?”. Znany typ pola z
                  ukrytym kosztem pokazuje „?” zamiast liczby. Widoczność kosztu
                  odkrywa też typ pola.
                </p>
              </>
            )}
          </div>
        </section>
        <section className="panel lobby-players-panel">
          <div className="panel-header">
            <div>
              <small className="panel-kicker">UCZESTNICY</small>
              <h2>
                Gracze{' '}
                <span>
                  {playerCount}/{maximumPlayers}
                </span>
              </h2>
            </div>
            {isHost && room?.status === 'LOBBY' && (
              <button
                type="button"
                className="lobby-add-bot"
                disabled={playerCount >= maximumPlayers}
                onClick={addBot}
              >
                + Dodaj bota
              </button>
            )}
          </div>
          <ul className="player-list">
            {room?.players.map((player, index) => (
              <li key={player.id}>
                <span className="lobby-player-position" aria-hidden="true">
                  {index + 1}
                </span>
                <PlayerBadge
                  index={index}
                  color={player.color}
                  symbol={player.symbol}
                />
                <span className="lobby-player-copy">
                  <strong>{player.name}</strong>
                  <small>
                    {player.isBot
                      ? 'Bot'
                      : player.connected
                        ? 'Połączony'
                        : 'Łączy się ponownie'}
                  </small>
                </span>
                {player.id === room.hostPlayerId && (
                  <span className="lobby-host-badge">Gospodarz</span>
                )}
                {isHost && room.status === 'LOBBY' && (
                  <span
                    className="lobby-order-controls"
                    aria-label={`Zmień pozycję gracza ${player.name}`}
                  >
                    <button
                      type="button"
                      disabled={index === 0}
                      aria-label={`Przesuń ${player.name} wyżej`}
                      title="Przesuń wyżej"
                      onClick={() => movePlayerInOrder(index, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      disabled={index === room.players.length - 1}
                      aria-label={`Przesuń ${player.name} niżej`}
                      title="Przesuń niżej"
                      onClick={() => movePlayerInOrder(index, 1)}
                    >
                      ↓
                    </button>
                  </span>
                )}
                {isHost && player.isBot && (
                  <IconButton
                    type="button"
                    className="lobby-remove-bot"
                    aria-label={`Usuń ${player.name}`}
                    title={`Usuń ${player.name}`}
                    onClick={() => removeBot(player.id)}
                    icon="close"
                  />
                )}
              </li>
            ))}
          </ul>
          <p className="lobby-player-hint">
            Do rozpoczęcia gry potrzeba co najmniej dwóch graczy.
          </p>
          {me && room?.status === 'LOBBY' && (
            <div className="player-appearance-picker">
              <strong>Twój gracz</strong>
              <form
                className="lobby-player-name"
                onSubmit={(event) => {
                  event.preventDefault()
                  const name = String(
                    new FormData(event.currentTarget).get('playerName') ?? '',
                  ).trim()
                  if (name && name !== me.name) updatePlayerName(name)
                }}
              >
                <label htmlFor="lobby-player-name">Nazwa gracza</label>
                <div>
                  <input
                    key={me.name}
                    id="lobby-player-name"
                    name="playerName"
                    defaultValue={me.name}
                    minLength={1}
                    maxLength={24}
                    required
                  />
                  <button type="submit">Zapisz</button>
                </div>
              </form>
              <span>Kolor</span>
              <div
                className="appearance-options"
                role="group"
                aria-label="Kolor pionka"
              >
                {PLAYER_COLORS.map((color) => {
                  const taken = room.players.some(
                    (player) => player.id !== me.id && player.color === color,
                  )
                  return (
                    <button
                      key={color}
                      type="button"
                      className="appearance-color"
                      style={{ backgroundColor: color }}
                      aria-label={`Kolor ${PLAYER_COLORS.indexOf(color) + 1}${taken ? ' — zajęty' : ''}`}
                      aria-pressed={myColor === color}
                      disabled={taken}
                      onClick={() => updateAppearance(color, mySymbol)}
                    />
                  )
                })}
              </div>
              <span>Symbol</span>
              <div
                className="appearance-options"
                role="group"
                aria-label="Symbol pionka"
              >
                {PLAYER_SYMBOLS.map((symbol) => (
                  <button
                    key={symbol}
                    type="button"
                    className="appearance-symbol"
                    style={{ backgroundColor: myColor }}
                    aria-label={playerSymbolLabels[symbol]}
                    aria-pressed={mySymbol === symbol}
                    title={playerSymbolLabels[symbol]}
                    onClick={() => updateAppearance(myColor, symbol)}
                  >
                    <PlayerSymbol symbol={symbol} size={19} />
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
        <section className="panel lobby-settings-panel lobby-map-panel">
          <div className="panel-header">
            <div>
              <small className="panel-kicker">TWOJA TRASA</small>
              <h2>Ustawienia mapy</h2>
              <p>
                {room?.customMapName
                  ? `Wybrana mapa: ${room.customMapName}`
                  : isHost
                    ? 'Dopasuj wyprawę przed startem.'
                    : 'Gospodarz ustala zasady tej wyprawy.'}
              </p>
            </div>
          </div>
          {room && (
            <div className="lobby-map-preview">
              <MapShapePreview shape={room.mapShape} map={room.customMap} />
              <p>
                {room.customMap
                  ? 'Podgląd całej zapisanej mapy wraz z terenami i kosztami.'
                  : 'Kolory odróżniają płatki. Tereny i koszty pozostają ukryte.'}
              </p>
            </div>
          )}
          <div className="form-grid compact-grid">
            <label>
              Źródło mapy
              <select
                value={room?.customMapId ?? ''}
                disabled={!isHost}
                onChange={(event) => updateMap(event.target.value || undefined)}
              >
                <option value="">Generator map</option>
                {customMaps.map((customMap) => (
                  <option key={customMap.id} value={customMap.id}>
                    {customMap.name}
                  </option>
                ))}
              </select>
            </label>
            {!room?.customMapId && (
              <>
                <label>
                  Ziarno mapy
                  <input
                    value={settings.seed}
                    disabled={!isHost}
                    onChange={(event) =>
                      updateSettings({
                        ...settings,
                        seed: event.target.value,
                      })
                    }
                  />
                </label>
                <label>
                  Poziom trudności
                  <select
                    value={settings.difficulty}
                    disabled={!isHost}
                    onChange={(event) =>
                      updateSettings({
                        ...settings,
                        difficulty: event.target.value as GameDifficulty,
                      })
                    }
                  >
                    {GAME_DIFFICULTIES.map((difficulty) => (
                      <option key={difficulty} value={difficulty}>
                        {difficultyLabels[difficulty]}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Rozmiar krawędzi segmentu
                  <select
                    value={settings.segmentEdgeLength ?? 7}
                    disabled={!isHost}
                    onChange={(event) =>
                      updateSettings({
                        ...settings,
                        segmentEdgeLength: Number(event.target.value),
                      })
                    }
                  >
                    {[5, 6, 7, 8, 9].map((length) => (
                      <option key={length} value={length}>
                        {length} heksów
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Kształt mapy
                  <select
                    value={settings.mapShape ?? 'RANDOM'}
                    disabled={!isHost}
                    onChange={(event) => {
                      const mapShape = event.target.value as MapShape
                      updateSettings({
                        ...settings,
                        mapShape,
                        petalCount: Math.max(
                          settings.petalCount,
                          getMinimumPetalCount(mapShape),
                        ),
                      })
                    }}
                  >
                    {MAP_SHAPES.map((shape) => (
                      <option key={shape} value={shape}>
                        {mapShapeLabels[shape]}
                        {getMinimumPetalCount(shape) > 3
                          ? ` (min. ${getMinimumPetalCount(shape)})`
                          : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Liczba połączonych płatków
                  <select
                    value={settings.petalCount}
                    disabled={!isHost}
                    onChange={(event) =>
                      updateSettings({
                        ...settings,
                        petalCount: Number(event.target.value),
                      })
                    }
                  >
                    {Array.from(
                      { length: 13 - getMinimumPetalCount(settings.mapShape) },
                      (_, index) =>
                        index + getMinimumPetalCount(settings.mapShape),
                    ).map((count) => (
                      <option key={count} value={count}>
                        {count}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Liczba smoków
                  <select
                    value={settings.dragonCount ?? 0}
                    disabled={!isHost}
                    onChange={(event) =>
                      updateSettings({
                        ...settings,
                        dragonCount: Number(event.target.value),
                      })
                    }
                  >
                    {[0, 1, 2, 3].map((count) => (
                      <option key={count} value={count}>
                        {count}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Min. kręgów run na płatek
                  <select
                    value={settings.campCountMinPerPetal}
                    disabled={!isHost}
                    onChange={(event) => {
                      const minimum = Number(event.target.value)
                      updateSettings({
                        ...settings,
                        campCountMinPerPetal: minimum,
                        campCountMaxPerPetal: Math.max(
                          minimum,
                          settings.campCountMaxPerPetal,
                        ),
                      })
                    }}
                  >
                    {Array.from({ length: 4 }, (_, count) => (
                      <option key={count} value={count}>
                        {count}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Maks. kręgów run na płatek
                  <select
                    value={settings.campCountMaxPerPetal}
                    disabled={!isHost}
                    onChange={(event) => {
                      const maximum = Number(event.target.value)
                      updateSettings({
                        ...settings,
                        campCountMinPerPetal: Math.min(
                          settings.campCountMinPerPetal,
                          maximum,
                        ),
                        campCountMaxPerPetal: maximum,
                      })
                    }}
                  >
                    {Array.from({ length: 5 }, (_, index) => index + 1).map(
                      (count) => (
                        <option key={count} value={count}>
                          {count}
                        </option>
                      ),
                    )}
                  </select>
                </label>
              </>
            )}
          </div>
          {isHost && !room?.customMapId && (
            <div className="hero-actions lobby-start-actions">
              <button
                type="button"
                onClick={() =>
                  updateSettings({ ...settings, seed: randomSeed() })
                }
              >
                Losuj ziarno
              </button>
            </div>
          )}
        </section>
      </div>
    </main>
  )
}
