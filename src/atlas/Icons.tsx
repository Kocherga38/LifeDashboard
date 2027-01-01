import type { AtlasItem } from '../../shared/atlas'

const paths = {
  document: 'M6 3h8l5 5v13H5V3h1Zm8 0v6h5M9 13h6m-6 4h4',
  board: 'M3 4h18v16H3zM7 8h4v5H7zm7 3h3v5h-3z',
  folder: 'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  star: 'm12 2 3 6.4 7 1-5 5 1.2 7-6.2-3.3-6.2 3.3 1.2-7-5-5 7-1z',
  panel: 'M3 4h18v16H3zM9 4v16',
  focus: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
  exit: 'M9 4v5H4m11-5v5h5m-5 11v-5h5M9 20v-5H4',
  import: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  plus: 'M5 12h14M12 5v14',
  close: 'M6 6l12 12M6 18 18 6',
  right: 'm9 6 6 6-6 6',
  more: 'M5 12h.2M12 12h.2M19 12h.2',
  edit: 'm15 6 3-3 3 3-3 3M15 6 4 17l-1 4 4-1L18 9z',
  duplicate: 'M8 8h12v13H8zM15 5V3H4v13h1',
  delete: 'M3 6h18m-15 0 1 15h10l1-15M9 6V3h6v3m-5 5v6m4-6v6',
  check: 'm4 12 5 5L20 6',
  sort: 'M3 6h12M3 12h9M3 18h6m9-12v13m-3-3 3 3 3-3'
}

export function Icon({ name, filled = false }: { name: keyof typeof paths; filled?: boolean }) {
  return <svg className="atlas-icon" aria-hidden="true" viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'}
    stroke="currentColor" strokeWidth={name === 'more' ? 3.5 : 1.7} strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>
}

export function AtlasLogo() {
  return <svg aria-hidden="true" width="104" height="90" viewBox="0 0 104 90" fill="none">
    <path d="M6 21 36 9v61L6 82Z" fill="#a5ce8b" />
    <path d="m36 9 32 12v61L36 70Z" fill="#659775" />
    <path d="M68 21 98 9v61L68 82Z" fill="#cbe796" />
    <g stroke="#193f30" strokeWidth="1.5" opacity=".58">
      <path d="M6 38c16-2 14-18 30-15s15 20 32 16 15-15 30-17M6 46c19-3 20-19 30-16s17 19 32 16 19-16 30-16" />
      <path d="M6 73c10-21 25-27 39-15s26 17 42-1q6-7 11-8M6 61q19-27 42-10t36 0q8-10 14-10M14 79q11-24 27-16t26 12q14 1 23-10l8-7" />
    </g>
    <path d="M68 4q2 16 18 18-16 2-18 18-2-16-18-18Q66 20 68 4Z" fill="#f3fbd5" stroke="#1b3127" strokeWidth="3" strokeLinejoin="round" />
  </svg>
}

export function PageIcon({ item }: { item: AtlasItem }) {
  const emoji = item.document?.appearance.emoji
  return emoji ? <i className="doc-page-emoji" aria-hidden="true">{emoji}</i> : <Icon name={item.kind} />
}
