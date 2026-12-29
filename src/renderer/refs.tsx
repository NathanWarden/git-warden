import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Check } from 'lucide-react';

/** Long lists show this many matches. The search box still covers every name. */
const shownLimit = 200;

/** A searchable list of branches or tags for the branch menu. About five rows show before it scrolls. */
export function RefList({ title, noun, icon, names, current, disabled, autoFocus, describe, choose }: {
  title: string; noun: string; icon: ReactNode; names: string[]; current?: string; disabled: boolean; autoFocus?: boolean;
  describe: (name: string) => string; choose: (name: string) => void;
}) {
  const [query, setQuery] = useState('');
  const search = query.trim().toLowerCase();
  const matches = useMemo(() => names.filter(name => name.toLowerCase().includes(search)), [names, search]);
  return <section className="ref-list" aria-label={title}>
    <header>{icon}<strong>{title}</strong><span>{search ? `${matches.length} of ${names.length}` : names.length}</span></header>
    <input type="search" aria-label={`Filter ${title.toLowerCase()}`} placeholder={`Filter ${title.toLowerCase()}`}
      autoFocus={autoFocus} disabled={!names.length} value={query} onChange={event => setQuery(event.target.value)} />
    <div className="ref-rows">
      {matches.slice(0, shownLimit).map(name => <button key={name} disabled={disabled} aria-current={name === current || undefined}
        title={name === current ? `${name} (current ${noun})` : describe(name)}
        onClick={() => { if (name !== current) choose(name); }}>
        <span className="ref-check">{name === current && <Check size={14} />}</span><span className="menu-label" dir="rtl"><bdi>{name}</bdi></span>
      </button>)}
      {!matches.length && <p>{names.length ? `No ${title.toLowerCase()} match “${query.trim()}”` : `No local ${title.toLowerCase()}`}</p>}
      {matches.length > shownLimit && <p>{matches.length - shownLimit} more. Filter to find them.</p>}
    </div>
  </section>;
}
