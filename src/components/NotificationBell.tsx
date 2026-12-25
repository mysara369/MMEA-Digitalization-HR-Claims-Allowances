import { Link, useRouterState } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { formatTimestamp } from '~/lib/status-labels'
import type { NotificationView } from '~/server/notifications'

/** The latest "mark read" still on its way. The next page's bell waits for it, or its count could be out of date. */
let marking: Promise<unknown> = Promise.resolve()
function markRead(id: string) {
  marking = fetch(`/api/v1/notifications/${id}/read`, { method: 'POST', keepalive: true }).catch(() => undefined)
}

/** The header bell on every signed-in page: my notifications and how many are unread (ticket 10). */
export function NotificationBell() {
  const [data, setData] = useState<{ items: NotificationView[]; unread: number } | null>(null)
  const [failed, setFailed] = useState(false)
  const box = useRef<HTMLDetailsElement>(null)
  // Changes on every page load and after an action refreshes the page, so the count keeps up.
  const loadedAt = useRouterState({ select: (s) => Math.max(0, ...s.matches.map((m) => m.updatedAt)) })

  useEffect(() => {
    let current = true
    const load = () => {
      if (document.visibilityState === 'hidden') return
      marking
        .then(() => fetch('/api/v1/notifications'))
        .then(async (r) => {
          if (!r.ok) throw new Error()
          return (await r.json()) as { items: NotificationView[]; unread: number }
        })
        .then((d) => {
          if (!current) return
          setData(d)
          setFailed(false)
        })
        .catch(() => current && setFailed(true))
    }
    load()
    document.addEventListener('visibilitychange', load)
    return () => {
      current = false
      document.removeEventListener('visibilitychange', load)
    }
  }, [loadedAt])

  const unread = data?.unread ?? 0
  function open(n: NotificationView) {
    if (box.current) box.current.open = false
    if (n.read) return
    setData((d) => d && { items: d.items.map((i) => (i.id === n.id ? { ...i, read: true } : i)), unread: Math.max(0, d.unread - 1) })
    markRead(n.id)
  }

  return (
    <details className="bell" ref={box} data-testid="bell">
      <summary aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 8 3 8H3s3-1 3-8" />
          <path d="M10 20a2 2 0 0 0 4 0" />
        </svg>
        {unread > 0 && <i data-testid="unread">{unread > 99 ? '99+' : unread}</i>}
      </summary>
      <div className="bell-panel">
        <b>Notifications</b>
        {failed && !data ? (
          <p>Notifications can't be loaded right now.</p>
        ) : !data ? (
          <p>Loading…</p>
        ) : data.items.length === 0 ? (
          <p>Nothing new.</p>
        ) : (
          <ul>
            {data.items.map((n) => (
              <li key={n.id} className={n.read ? undefined : 'unread'}>
                <Link to={n.kind === 'own' ? '/applications/$id' : '/queue/$id'} params={{ id: n.applicationId }} onClick={() => open(n)}>
                  {n.text}
                </Link>
                <span className="muted small-note">
                  {formatTimestamp(n.at)}
                  {!n.read && ' · unread'}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  )
}
