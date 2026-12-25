export default function StarButton({ starred, label, onToggle }: { starred: boolean; label: string; onToggle: () => void }) {
  return (
    <button type="button" aria-pressed={starred} aria-label={`${starred ? 'Unstar' : 'Star'} ${label}`} onClick={onToggle}
      title={starred ? 'Starred' : 'Star'}
      className={`rounded-md px-1.5 py-0.5 text-lg leading-none transition duration-150 active:scale-90 hover:bg-bg ${starred ? 'text-amber-500' : 'text-muted'}`}>
      {starred ? '★' : '☆'}
    </button>
  )
}
