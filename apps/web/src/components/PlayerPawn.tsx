import { useId } from 'react'
import type { PlayerState } from '@shared'
import { playerColor, playerSymbol } from '../playerColors.js'
import { PlayerSymbol } from './PlayerSymbol.js'

interface PlayerPawnProps {
  player: PlayerState
  index: number
  local: boolean
  x?: number
  y?: number
}

export function PlayerPawn({
  player,
  index,
  local,
  x = 0,
  y = 0,
}: PlayerPawnProps) {
  const id = useId()
  const color = playerColor(index, player.color)
  const rim = local ? '#fff4bd' : '#102031'
  const finish = `url(#${id}-finish)`
  const body = 'M-4 4 Q-3 9 -7 12 C-9 16 9 16 7 12 Q3 9 4 4Z'

  return (
    <g
      transform={`translate(${x} ${y}) scale(${local ? 1 : 0.84})`}
      fill={color}
    >
      <defs>
        <radialGradient id={`${id}-orb`} cx="34%" cy="26%" r="75%">
          <stop stopColor="white" stopOpacity=".78" />
          <stop offset=".58" stopColor="white" stopOpacity=".12" />
          <stop offset=".91" stopColor="#091126" stopOpacity=".48" />
          <stop offset="1" stopColor="white" stopOpacity=".28" />
        </radialGradient>
        <linearGradient id={`${id}-finish`}>
          <stop stopColor="#071329" stopOpacity=".55" />
          <stop offset=".24" stopColor="white" stopOpacity=".68" />
          <stop offset=".48" stopColor="white" stopOpacity="0" />
          <stop offset=".84" stopColor="#071329" stopOpacity=".65" />
          <stop offset="1" stopColor="white" stopOpacity=".18" />
        </linearGradient>
      </defs>
      <ellipse cx="1" cy="17" rx="10" ry="3" fill="#091126" opacity=".45" />
      <path
        d="M-9 13 V16 C-9 20 9 20 9 16 V13Z"
        fill="#162137"
        stroke={rim}
        strokeWidth="1.5"
      />
      <ellipse cy="13.5" rx="9" ry="3" stroke={rim} />
      <ellipse cy="13.5" rx="9" ry="3" fill={finish} />
      <path d={body} stroke={rim} strokeWidth="1.4" />
      <path d={body} fill={finish} />
      <ellipse
        cy="6"
        rx="5.6"
        ry="1.9"
        fill="#eeb853"
        stroke="#67401c"
        strokeWidth=".6"
      />
      <ellipse cy="6" rx="5.6" ry="1.9" fill={finish} />
      <circle cy="-2" r="8.5" stroke={rim} strokeWidth={local ? 2 : 1.5} />
      <circle cy="-2" r="8.5" fill={`url(#${id}-orb)`} />
      <PlayerSymbol
        symbol={playerSymbol(index, player.symbol)}
        size={13}
        x={-6.5}
        y={-8.5}
      />
      <path
        d="M-6 -6 Q-5 -8 -2 -9"
        fill="none"
        stroke="white"
        strokeLinecap="round"
        opacity=".85"
      />
    </g>
  )
}
