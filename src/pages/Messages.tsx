import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Flag, MessageSquare, RefreshCw, Send } from 'lucide-react'
import { toast } from 'sonner'
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { useAuth } from '@/hooks/useAuth'
import {
  MESSAGE_BODY_LIMIT, MESSAGE_PAGE_SIZE, MESSAGE_REPORT_LIMIT, blockStudioMessages, bodyLength, getMessagePeer,
  getStudioMessageAccess, getStudioMessageTarget, listStudioInbox, listStudioMessageReports, listStudioMessages,
  markStudioMessagesRead, newestMessagePage, reportStudioMessage, requestStudioMessages,
  resolveStudioMessageReport, respondToStudioRequest, reviewStudioMessageReport, sendStudioMessage,
  studioMessageError,
} from '@/lib/studioMessages'
import type {
  StudioMessage, StudioMessageReportDetail, StudioReportResolution, StudioThread,
} from '@/lib/studioMessages'
import { cn } from '@/lib/utils'

const panel = 'min-w-0 rounded-[var(--app-radius)] border border-[var(--app-line)] bg-[var(--app-surface)]'
const muted = 'text-sm leading-6 text-[var(--app-muted)]'
const field = 'w-full rounded-[var(--app-radius)] border border-[var(--app-line)] bg-[var(--app-surface)] px-3 py-2 text-sm leading-6 text-[var(--app-ink)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-accent)]'
const displayTime = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
})

function MessageTime({ value }: { value: string }) {
  return <time dateTime={value}>{displayTime.format(new Date(value))}</time>
}

function MessageError({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
      <span>{error}</span>
      {onRetry && <Button type="button" variant="ghost" size="sm" onClick={onRetry}>重试</Button>}
    </div>
  )
}

function usePeriodicRefresh(refresh: () => Promise<unknown>, every: number) {
  useEffect(() => {
    void refresh()
    if (!every) return

    const whenVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    const timer = window.setInterval(whenVisible, every)
    document.addEventListener('visibilitychange', whenVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', whenVisible)
    }
  }, [refresh, every])
}

function useStudioQuery<T>(load: () => Promise<T>, fallbackError: string, every = 0) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState('')
  const requestNumber = useRef(0)

  useEffect(() => () => { requestNumber.current += 1 }, [])
  const refresh = useCallback(async () => {
    const current = ++requestNumber.current
    try {
      const result = await load()
      if (requestNumber.current === current) {
        setData(result)
        setError('')
      }
    } catch (err) {
      if (requestNumber.current === current) setError(studioMessageError(err, fallbackError))
    }
  }, [fallbackError, load])

  usePeriodicRefresh(refresh, every)
  return { data, error, refresh }
}

export default function Messages() {
  const { user, loading } = useAuth()
  const { pathname, search } = useLocation()
  return (
    <div className="quiet-page space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--app-line)] pb-4">
        <h1 className="quiet-display text-3xl sm:text-4xl">私信</h1>
        <Button variant="ghost" size="sm" asChild><Link to="/community">学习社区</Link></Button>
      </header>
      {loading ? <p role="status" className={muted}>正在读取登录状态…</p> : user ? (
        <SignedInMessages key={user.id} userId={user.id} />
      ) : (
        <section className={cn(panel, 'space-y-3 p-5')}>
          <p className={muted}>登录后即可查看会话和发送私信邀请。</p>
          <Button asChild><Link to={`/login?next=${encodeURIComponent(pathname + search)}`}>登录</Link></Button>
        </section>
      )}
    </div>
  )
}

function SignedInMessages({ userId }: { userId: string }) {
  const access = useStudioQuery(getStudioMessageAccess, '暂时无法读取私信权限。', 45_000)
  const [params, setParams] = useSearchParams()
  const rawPeer = params.get('to')
  const peer = getMessagePeer(rawPeer, userId)
  const reviewMode = access.data?.operator && params.get('view') === 'reports'

  return (
    <>
      {access.error && <MessageError error={access.error} onRetry={access.refresh} />}
      {!access.data && !access.error && <p role="status" className={muted}>正在打开私信…</p>}
      {access.data?.operator && (
        <nav aria-label="私信管理" className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" aria-pressed={!reviewMode} onClick={() => setParams(peer ? { to: peer } : {})}>收件箱</Button>
          <Button type="button" variant="outline" aria-pressed={reviewMode} onClick={() => setParams({ view: 'reports' })}>举报审阅</Button>
        </nav>
      )}
      {reviewMode ? <StudioMessageModeration /> : access.data?.enabled ? (
        <Inbox userId={userId} peer={peer} invalidTarget={rawPeer !== null && peer === null} />
      ) : access.data && <p className={cn(panel, muted, 'p-5')}>私信暂未开放。</p>}
    </>
  )
}

function threadLabel(thread: StudioThread) {
  switch (thread.state) {
    case 'accepted': return thread.unread ? '有新消息' : '已接受'
    case 'pending': return thread.incoming ? '收到邀请' : '等待对方接受'
    case 'rejected': return '邀请已拒绝'
    case 'blocked': return '已停止收发'
  }
}

type InboxPage = {
  items: StudioThread[]
  cursor: StudioThread | null
}

function Inbox({ userId, peer, invalidTarget }: { userId: string; peer: string | null; invalidTarget: boolean }) {
  const [page, setPage] = useState<InboxPage>()
  const [error, setError] = useState('')
  const [loadingOlder, setLoadingOlder] = useState(false)
  const loadingCurrent = useRef(false)

  const refresh = useCallback(async () => {
    if (loadingCurrent.current) return
    loadingCurrent.current = true
    try {
      const rows = await listStudioInbox()
      const latest = rows.slice(0, MESSAGE_PAGE_SIZE)
      setPage((current) => {
        const merged = new Map(current?.items.map((item) => [item.id, item]))
        for (const item of latest) merged.set(item.id, item)
        const items = [...merged.values()].sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id.localeCompare(a.id))
        return {
          items,
          cursor: current?.cursor
            ?? (rows.length > MESSAGE_PAGE_SIZE ? latest.at(-1) ?? null : null),
        }
      })
      setError('')
    } catch (err) {
      setError(studioMessageError(err, '暂时无法读取收件箱。'))
    } finally {
      loadingCurrent.current = false
    }
  }, [])

  usePeriodicRefresh(refresh, 15_000)

  async function loadOlder() {
    if (!page?.cursor || loadingOlder) return
    setLoadingOlder(true)
    try {
      const rows = await listStudioInbox(page.cursor)
      const older = rows.slice(0, MESSAGE_PAGE_SIZE)
      setPage((current) => {
        if (!current) return current
        const seen = new Set(current.items.map((item) => item.id))
        return {
          items: [...current.items, ...older.filter((item) => !seen.has(item.id))],
          cursor: rows.length > MESSAGE_PAGE_SIZE ? older.at(-1) ?? null : null,
        }
      })
      setError('')
    } catch (err) {
      setError(studioMessageError(err, '暂时无法读取更早的会话。'))
    } finally {
      setLoadingOlder(false)
    }
  }

  const showDetail = peer !== null || invalidTarget
  return (
    <div className="grid gap-4 md:grid-cols-[minmax(14rem,0.72fr)_minmax(0,2fr)]">
      <section aria-labelledby="studio-inbox-title" className={cn(panel, 'self-start p-4', showDetail && 'hidden md:block')}>
        <div className="flex items-center justify-between">
          <h2 id="studio-inbox-title" className="font-semibold">会话</h2>
          <Button type="button" variant="ghost" size="icon" aria-label="刷新会话" onClick={refresh}><RefreshCw aria-hidden /></Button>
        </div>
        {error && <MessageError error={error} onRetry={refresh} />}
        {!page && !error && <p role="status" className={muted}>正在读取会话…</p>}
        {page?.items.length === 0 && <p className={muted}>暂无会话。可从社区作者的帖子发起邀请。</p>}
        {!!page?.items.length && (
          <ul className="mt-2 max-h-[65dvh] space-y-1 overflow-y-auto">
            {page.items.map((thread) => (
              <li key={thread.id}>
                <Link
                  to={`/messages?to=${thread.peer_id}`}
                  aria-current={peer === thread.peer_id ? 'page' : undefined}
                  className={cn('block rounded-lg px-3 py-2 hover:bg-[var(--app-paper)]',
                    peer === thread.peer_id && 'bg-[var(--app-accent-soft)] text-[var(--app-accent)]')}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 break-words text-sm font-semibold">{thread.display_name}</span>
                    <span className="shrink-0 pt-0.5 text-xs text-[var(--app-muted)]"><MessageTime value={thread.updated_at} /></span>
                  </div>
                  <span className={cn('text-xs', thread.unread || thread.incoming ? 'font-semibold text-[var(--app-accent)]' : 'text-[var(--app-muted)]')}>
                    {threadLabel(thread)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {page?.cursor && <Button type="button" variant="ghost" size="sm" disabled={loadingOlder} onClick={loadOlder}>加载更早会话</Button>}
      </section>

      {peer ? (
        <Conversation key={peer} peer={peer} userId={userId} updateInbox={refresh} />
      ) : invalidTarget ? (
        <section className={cn(panel, 'space-y-3 p-5')}>
          <BackToInbox />
          <h2 className="font-semibold">无法打开私信邀请</h2>
          <p className={muted}>请从社区作者的帖子进入私信。</p>
        </section>
      ) : (
        <section className={cn(panel, 'hidden min-h-64 flex-col items-center justify-center gap-3 p-6 md:flex')}>
          <MessageSquare className="size-7 text-[var(--app-accent)]" aria-hidden />
          <p className={muted}>选择会话查看私信。</p>
        </section>
      )}
    </div>
  )
}

function BackToInbox() {
  return (
    <Button variant="ghost" size="sm" className="-ml-2 md:hidden" asChild>
      <Link to="/messages"><ArrowLeft aria-hidden /> 返回会话</Link>
    </Button>
  )
}

function Conversation({ peer, userId, updateInbox }: {
  peer: string; userId: string; updateInbox: () => Promise<void>;
}) {
  const load = useCallback(() => getStudioMessageTarget(peer), [peer])
  const target = useStudioQuery(load, '暂时无法打开会话。', 15_000)
  const [working, setWorking] = useState(false)
  const [actionError, setActionError] = useState('')
  const [blockOpen, setBlockOpen] = useState(false)
  const thread = target.data?.thread

  async function perform(action: () => Promise<unknown>) {
    if (working) return
    setWorking(true)
    setActionError('')
    try {
      await action()
      setBlockOpen(false)
      await Promise.all([target.refresh(), updateInbox()])
    } catch (err) {
      setActionError(studioMessageError(err))
    } finally {
      setWorking(false)
    }
  }

  return (
    <section aria-label="私信会话" className={cn(panel, 'self-start p-4 sm:p-5')}>
      <BackToInbox />
      {target.error && <MessageError error={target.error} onRetry={target.refresh} />}
      {target.data === undefined && !target.error && <p role="status" className={muted}>正在打开会话…</p>}
      {target.data === null && <p className={muted}>该社区成员无法接收私信邀请。</p>}
      {target.data && (
        <>
          <header className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--app-line)] pb-4">
            <h2 className="min-w-0 break-words text-lg font-semibold">{target.data.display_name}</h2>
            {thread && thread.state !== 'rejected' && thread.state !== 'blocked' && (
              <AlertDialog open={blockOpen} onOpenChange={setBlockOpen}>
                <AlertDialogTrigger asChild><Button type="button" size="sm" variant="ghost" disabled={working}>屏蔽</Button></AlertDialogTrigger>
                <AlertDialogContent className="w-[calc(100%-2rem)]">
                  <AlertDialogHeader>
                    <AlertDialogTitle>屏蔽此会话？</AlertDialogTitle>
                    <AlertDialogDescription>屏蔽后，双方将无法继续发送私信或重新发起邀请。已发送的消息仍可查看。</AlertDialogDescription>
                  </AlertDialogHeader>
                  {actionError && <MessageError error={actionError} />}
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={working}>取消</AlertDialogCancel>
                    <Button type="button" disabled={working} onClick={() => perform(() => blockStudioMessages(thread.id))}>确认屏蔽</Button>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
          </header>
          {actionError && !blockOpen && <MessageError error={actionError} />}

          {!thread && <div className="space-y-3">
            <p className={muted}>对方接受邀请后，双方才可以发送纯文字私信。</p>
            <Button type="button" disabled={working} onClick={() => perform(() => requestStudioMessages(peer))}>发送私信邀请</Button>
          </div>}
          {thread?.state === 'pending' && (
            thread.incoming ? (
              <div className="space-y-3">
                <p className={muted}>对方邀请你开启私信。接受后，双方可以发送文字消息。</p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" disabled={working} onClick={() => perform(() => respondToStudioRequest(thread.id, true))}>接受邀请</Button>
                  <Button type="button" variant="outline" disabled={working} onClick={() => perform(() => respondToStudioRequest(thread.id, false))}>拒绝</Button>
                </div>
              </div>
            ) : <p className={muted}>邀请已发出，等待对方接受。</p>
          )}
          {thread?.state === 'rejected' && <p className={muted}>私信邀请已拒绝。</p>}
          {(thread?.state === 'accepted' || thread?.state === 'blocked') && (
            <MessageHistory key={thread.id} thread={thread} userId={userId}
              onMessageChange={async () => { await Promise.all([target.refresh(), updateInbox()]) }} />
          )}
        </>
      )}
    </section>
  )
}

function MessageHistory({ thread, userId, onMessageChange }: {
  thread: StudioThread; userId: string; onMessageChange: () => Promise<void>;
}) {
  const [history, setHistory] = useState<{ items: StudioMessage[]; hasOlder: boolean }>()
  const [error, setError] = useState('')
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const [report, setReport] = useState<StudioMessage | null>(null)
  const lastId = useRef<number | null>(null)
  const readId = useRef(0)
  const marking = useRef(false)
  const refreshing = useRef(false)
  const scroll = useRef<HTMLDivElement>(null)
  const restoreScroll = useRef<{ height: number; top: number } | null>(null)
  const stickToBottom = useRef(true)
  const retryToken = useRef<{ body: string; id: string } | null>(null)
  const afterChange = useRef(onMessageChange)

  useLayoutEffect(() => { afterChange.current = onMessageChange }, [onMessageChange])
  const acknowledge = useCallback(async () => {
    const currentLastId = lastId.current
    if (!currentLastId || currentLastId <= readId.current || marking.current || !stickToBottom.current
      || document.visibilityState !== 'visible') return
    marking.current = true
    try {
      await markStudioMessagesRead(thread.id, currentLastId)
      readId.current = currentLastId
      await afterChange.current()
    } catch {
      // The next history refresh retries the same read marker.
    } finally {
      marking.current = false
    }
  }, [thread.id])

  const refresh = useCallback(async () => {
    if (refreshing.current) return
    refreshing.current = true
    try {
      if (lastId.current === null) {
        const page = newestMessagePage(await listStudioMessages(thread.id))
        lastId.current = page.items.at(-1)?.id ?? 0
        setHistory(page)
      } else {
        let rows: StudioMessage[]
        do {
          rows = await listStudioMessages(thread.id, { after: lastId.current })
          if (rows.length) {
            lastId.current = rows.at(-1)!.id
            setHistory((current) => current && ({ ...current, items: [...current.items, ...rows] }))
          }
        } while (rows.length === MESSAGE_PAGE_SIZE)
      }
      setError('')
      void acknowledge()
    } catch (err) {
      setError(studioMessageError(err, '暂时无法读取私信记录。'))
    } finally {
      refreshing.current = false
    }
  }, [acknowledge, thread.id])

  usePeriodicRefresh(refresh, 8_000)
  useLayoutEffect(() => {
    if (!scroll.current) return
    if (restoreScroll.current) {
      scroll.current.scrollTop = restoreScroll.current.top + scroll.current.scrollHeight - restoreScroll.current.height
      restoreScroll.current = null
    } else if (stickToBottom.current) {
      scroll.current.scrollTop = scroll.current.scrollHeight
    }
  }, [history])

  function trackScroll() {
    const el = scroll.current
    if (!el) return
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 30
    if (stickToBottom.current) void acknowledge()
  }

  async function loadOlder() {
    const first = history?.items[0]?.id
    if (!first || loadingOlder) return
    setLoadingOlder(true)
    try {
      const page = newestMessagePage(await listStudioMessages(thread.id, { before: first }))
      const el = scroll.current
      restoreScroll.current = el ? { top: el.scrollTop, height: el.scrollHeight } : null
      setHistory((current) => current && ({ items: [...page.items, ...current.items], hasOlder: page.hasOlder }))
      setError('')
    } catch (err) {
      setError(studioMessageError(err, '暂时无法读取更早的私信。'))
    } finally {
      setLoadingOlder(false)
    }
  }

  async function send() {
    const body = draft.trim()
    const length = bodyLength(body)
    if (sending || !length || length > MESSAGE_BODY_LIMIT) return
    setSending(true)
    setSendError('')
    try {
      if (!retryToken.current || retryToken.current.body !== body) {
        retryToken.current = { body, id: crypto.randomUUID() }
      }
      await sendStudioMessage(thread.id, body, retryToken.current.id)
      setDraft('')
      retryToken.current = null
      stickToBottom.current = true
      await Promise.all([refresh(), onMessageChange()])
    } catch (err) {
      setSendError(studioMessageError(err, '私信发送失败，请重试。'))
    } finally {
      setSending(false)
    }
  }

  const count = bodyLength(draft)
  return (
    <div className="space-y-3">
      {thread.state === 'blocked' && <p className={muted}>此会话已停止收发。</p>}
      {error && <MessageError error={error} onRetry={refresh} />}
      {!history && !error && <p role="status" className={muted}>正在读取私信…</p>}
      {history?.items.length === 0 && thread.state === 'accepted' && <p className={muted}>邀请已接受，可以发送私信。</p>}
      {!!history?.items.length && (
        <div ref={scroll} onScroll={trackScroll} tabIndex={0} aria-label="私信记录" className="max-h-[53dvh] space-y-3 overflow-y-auto rounded-lg py-1 pr-2">
          {history.hasOlder && (
            <div className="text-center">
              <Button type="button" variant="ghost" size="sm" disabled={loadingOlder} onClick={loadOlder}>加载更早消息</Button>
            </div>
          )}
          <ol className="space-y-3" aria-live="polite">
            {history.items.map((message) => {
              const mine = message.sender_id === userId
              return (
                <li key={message.id} className={cn('flex flex-col gap-1', mine ? 'items-end' : 'items-start')}>
                  <div className={cn('max-w-[94%] whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-sm leading-6 sm:max-w-[83%]',
                    mine ? 'bg-[var(--app-accent-soft)] text-[var(--app-ink)]' : 'bg-[var(--app-paper)]')}>
                    {message.body}
                  </div>
                  <div className="flex items-center gap-2 px-1 text-xs text-[var(--app-muted)]">
                    <MessageTime value={message.created_at} />
                    {mine ? <span>{message.id <= thread.peer_read_id ? '已读' : '未读'}</span> : (
                      <button type="button" className="rounded px-1 py-1 hover:underline" onClick={() => setReport(message)} aria-label={`举报消息：${message.body.slice(0, 20)}`}>举报</button>
                    )}
                  </div>
                </li>
              )
            })}
          </ol>
        </div>
      )}
      {thread.state === 'accepted' && (
        <form className="space-y-2 border-t border-[var(--app-line)] pt-3" onSubmit={(event) => { event.preventDefault(); void send() }}>
          <label htmlFor="studio-message-body" className="text-sm font-medium">私信内容</label>
          <textarea id="studio-message-body" rows={3} className={field} value={draft} disabled={sending}
            placeholder="输入文字消息" onChange={(event) => setDraft(event.target.value)}
            aria-describedby="studio-message-count" />
          {sendError && <MessageError error={sendError} />}
          <div className="flex items-center justify-between gap-2">
            <span id="studio-message-count" className={count > MESSAGE_BODY_LIMIT ? 'text-xs text-red-800' : 'text-xs text-[var(--app-muted)]'}>{count} / {MESSAGE_BODY_LIMIT}</span>
            <Button type="submit" disabled={sending || !count || count > MESSAGE_BODY_LIMIT}><Send aria-hidden />{sending ? '正在发送…' : '发送'}</Button>
          </div>
        </form>
      )}
      {report && <ReportMessageDialog key={report.id} message={report} onClose={() => setReport(null)} />}
    </div>
  )
}

function ReportMessageDialog({ message, onClose }: { message: StudioMessage; onClose: () => void }) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const length = bodyLength(reason)

  async function report() {
    if (sending || !length || length > MESSAGE_REPORT_LIMIT) return
    setSending(true)
    setError('')
    try {
      await reportStudioMessage(message.id, reason)
      toast.success('举报已提交')
      onClose()
    } catch (err) {
      setError(studioMessageError(err, '举报未能提交，请重试。'))
    } finally {
      setSending(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !sending) onClose() }}>
      <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] overflow-y-auto" aria-describedby="studio-dm-report-description">
        <DialogHeader>
          <DialogTitle>举报私信</DialogTitle>
          <DialogDescription id="studio-dm-report-description">管理员可审阅此条私信及此前最多两条消息的节选，每次审阅都会记录。</DialogDescription>
        </DialogHeader>
        <blockquote className="max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded bg-[var(--app-paper)] p-3 text-sm">{message.body}</blockquote>
        <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void report() }}>
          <label htmlFor="studio-message-report-reason" className="text-sm font-medium">举报理由</label>
          <textarea id="studio-message-report-reason" className={field} rows={3} value={reason} disabled={sending}
            aria-describedby="studio-message-report-count" onChange={(event) => setReason(event.target.value)} />
          <p id="studio-message-report-count" className={length > MESSAGE_REPORT_LIMIT ? 'text-xs text-red-800' : 'text-xs text-[var(--app-muted)]'}>{length} / {MESSAGE_REPORT_LIMIT}</p>
          {error && <MessageError error={error} />}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={sending} onClick={onClose}>取消</Button>
            <Button type="submit" disabled={sending || !length || length > MESSAGE_REPORT_LIMIT}>{sending ? '正在提交…' : '提交举报'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function StudioMessageModeration() {
  const queue = useStudioQuery(listStudioMessageReports, '暂时无法读取私信举报。')
  const [selected, setSelected] = useState<StudioMessageReportDetail | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function openReport(id: string) {
    setBusy(true)
    setError('')
    try {
      setSelected(await reviewStudioMessageReport(id))
    } catch (err) {
      setError(studioMessageError(err, '暂时无法打开该举报。'))
    } finally {
      setBusy(false)
    }
  }

  async function resolve(resolution: StudioReportResolution) {
    if (!selected) return
    setBusy(true)
    setError('')
    try {
      await resolveStudioMessageReport(selected.id, resolution)
      setSelected(null)
      await queue.refresh()
    } catch (err) {
      setError(studioMessageError(err, '暂时无法保存处理结果。'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className={cn(panel, 'space-y-4 p-4 sm:p-5')} aria-labelledby="studio-dm-report-heading">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="studio-dm-report-heading" className="font-semibold">待审阅的私信举报</h2>
        <Button type="button" size="sm" variant="ghost" onClick={queue.refresh}><RefreshCw aria-hidden />刷新</Button>
      </header>
      {queue.error && <MessageError error={queue.error} onRetry={queue.refresh} />}
      {error && !selected && <MessageError error={error} />}
      {!queue.data && !queue.error && <p role="status" className={muted}>正在读取举报…</p>}
      {queue.data?.length === 0 && <p className={muted}>暂无待审阅的举报。</p>}
      {!!queue.data?.length && <ul className="divide-y divide-[var(--app-line)]">
        {queue.data.map((report) => (
          <li key={report.id} className="flex flex-wrap items-start justify-between gap-2 py-3">
            <div className="min-w-0 flex-1">
              <p className="whitespace-pre-wrap break-words text-sm">{report.reason}</p>
              <p className="mt-1 text-xs text-[var(--app-muted)]"><MessageTime value={report.created_at} /></p>
            </div>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => openReport(report.id)}><Flag aria-hidden />查看并记录审阅</Button>
          </li>
        ))}
      </ul>}
      {selected && (
        <Dialog open onOpenChange={(open) => { if (!open && !busy) setSelected(null) }}>
          <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] overflow-y-auto" aria-describedby="studio-dm-moderation-description">
            <DialogHeader>
              <DialogTitle>私信举报记录</DialogTitle>
              <DialogDescription id="studio-dm-moderation-description">本次查看已记入审阅日志。</DialogDescription>
            </DialogHeader>
            <dl className="space-y-2 text-sm">
              <div><dt className="font-medium">举报理由</dt><dd className="whitespace-pre-wrap break-words">{selected.reason}</dd></div>
              <div><dt className="font-medium">被举报账号</dt><dd className="break-all">{selected.reported_user_id}</dd></div>
            </dl>
            <ol className="space-y-2">
              {selected.evidence.map((message) => (
                <li key={message.id} className={cn('rounded-lg border p-2.5 text-sm', message.selected ? 'border-[var(--app-accent)]' : 'border-[var(--app-line)]')}>
                  <p className="text-xs font-medium text-[var(--app-muted)]">
                    {message.selected ? '举报消息' : message.sender_id === selected.reporter_id ? '举报人先前消息' : '被举报账号先前消息'} · <MessageTime value={message.created_at} />
                  </p>
                  <p className="mt-1 whitespace-pre-wrap break-words">{message.body}{message.truncated && '…'}</p>
                </li>
              ))}
            </ol>
            {error && <MessageError error={error} />}
            <DialogFooter>
              {selected.status === 'pending' ? (
                <>
                  <Button type="button" variant="outline" disabled={busy} onClick={() => resolve('dismissed')}>驳回举报</Button>
                  <Button type="button" disabled={busy} onClick={() => resolve('reviewed')}>标记已审阅</Button>
                </>
              ) : <p className={muted}>{selected.status === 'reviewed' ? '该举报已审阅。' : '该举报已驳回。'}</p>}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  )
}
