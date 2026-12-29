import type { ButtonHTMLAttributes } from 'react'

type IconButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'children' | 'aria-label'
> & {
  icon: 'close' | 'plus' | 'minus'
  'aria-label': string
}

const paths = {
  close: 'M6 6l12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
}

export function IconButton({
  icon,
  className = '',
  type = 'button',
  'aria-label': label,
  title = label,
  ...props
}: IconButtonProps) {
  return (
    <button
      {...props}
      type={type}
      className={`icon-button ${className}`.trim()}
      aria-label={label}
      title={title}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d={paths[icon]} />
      </svg>
    </button>
  )
}
