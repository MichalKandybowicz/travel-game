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
  const trim = local ? '#fff1b6' : '#d8a361'
  const cloak =
    'M-7 0 Q-10 -5 -4 -11 L1 -14 Q9 -10 7 0 L6 2 Q7 9 10 14 Q1 19 -10 14 Q-7 8 -7 0Z'
  const shield = 'M-5 3 L1 1 L8 3 Q9 12 1 16 Q-6 12 -5 3Z'

  return (
    <g
      transform={`translate(${x} ${y}) scale(${local ? 1 : 0.84})`}
      strokeLinejoin="round"
      strokeLinecap="round"
      fill={color}
    >
      <defs>
        <linearGradient id={`${id}-cloth`} x2="95%" y2="30%">
          <stop stopColor="#fff5ce" stopOpacity=".55" />
          <stop offset=".32" stopColor="#fff5ce" stopOpacity=".05" />
          <stop offset=".78" stopColor="#10152b" stopOpacity=".52" />
          <stop offset="1" stopColor="#10152b" stopOpacity=".8" />
        </linearGradient>
        <linearGradient id={`${id}-bronze`}>
          <stop stopColor="#502e20" />
          <stop offset=".26" stopColor="#edbd70" />
          <stop offset=".65" stopColor="#975731" />
          <stop offset="1" stopColor="#382421" />
        </linearGradient>
      </defs>
      <ellipse cy="17" rx="10" ry="3" fill="#101d22" opacity=".65" />
      <path
        d="M-10 14 V16 C-10 20 10 20 10 16 V14Z"
        fill={`url(#${id}-bronze)`}
        stroke="#211d23"
      />
      <ellipse
        cy="14"
        rx="10"
        ry="3"
        fill="#293535"
        stroke={trim}
        strokeWidth={local ? 1.5 : 0.8}
      />

      <path d={cloak} stroke={local ? trim : '#10232b'} strokeWidth="1.6" />
      <path d={cloak} fill={`url(#${id}-cloth)`} />
      <path
        d="M-6 1 L-8 14 L-4 9 L-4 15 L4 14 L8 15 L5 2Z"
        fill="#101b29"
        opacity=".52"
      />
      <path
        d="M-7 0 Q-6 -6 0 -9 Q6 -6 6 0 Q0 5 -7 0Z"
        fill="#101c27"
        stroke={trim}
        strokeWidth=".85"
      />
      <path
        d="M-3.5 -3 L-2 -2.6 M1 -2.6 L2.5 -3"
        stroke="#ffe7a0"
        strokeWidth="1.4"
      />
      <path d="M-7 -4 Q-5 -9 1 -12 L-1 -9Z" fill="#fff5cd" opacity=".48" />
      <path
        d="M-8 0 Q-4 4 6 1 L2 6 Q-5 5 -8 0Z"
        fill="#6a3827"
        stroke={trim}
        strokeWidth=".7"
      />

      <path d={shield} stroke="#2b2021" strokeWidth="2.6" />
      <path d={shield} stroke={trim} strokeWidth="1.4" />
      <path d="M-4 3.6 L1 2 V15 Q-5 11 -4 3.6Z" fill="#fff7de" opacity=".3" />
      <PlayerSymbol
        symbol={playerSymbol(index, player.symbol)}
        size={11}
        x={-4.25}
        y={2.2}
      />
    </g>
  )
}
