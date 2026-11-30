import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, ArrowUp, ArrowUpRight, BookOpen, Flag, Lightbulb, MessageCircle, Plus, ShieldCheck, Store } from 'lucide-react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { useAuth } from '@/hooks/useAuth'
import {
  communityAPI, communityError, communityReplyPageSize,
  type CommunityAudit, type CommunityKind, type CommunityOrder, type CommunityPost, type CommunityStatus,
} from '@/lib/community'
import { communityLessonLink } from '@/lib/communityLesson'

const labels: Record<CommunityKind, string> = { discussion: '学习讨论', suggestion: '功能建议' }
const statusLabels: Record<CommunityStatus, string> = { pending: '待处理', in_progress: '进行中', shipped: '已上线' }
const auditLabels: Record<CommunityAudit['action'], string> = {
  post_hidden: '隐藏帖子', post_restored: '恢复帖子', reply_hidden: '隐藏回复', reply_restored: '恢复回复',
  report_dismissed: '关闭举报', suggestion_status: '更新建议状态',
}
const reportLabels = { open: '待处理', resolved: '已处理', dismissed: '已关闭' }
const timestamp = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const fieldClass = 'w-full min-w-0 rounded-lg border border-[var(--app-line)] bg-[var(--app-surface)] px-3 py-2 text-sm text-[var(--app-ink)]'

type Viewer = { id?: string; operator: boolean; messages: boolean; login: string }
type LoadState<T> = { key: string; phase: 'ready'; value: T } | { key: string; phase: 'error'; error: string }

function useCommunityLoad<T>(key: string, load: () => Promise<T>) {
  const [result, setResult] = useState<LoadState<T>>()
  const [version, setVersion] = useState(0)
  const requestKey = JSON.stringify([key, version])
  useEffect(() => {
    let active = true
    void load().then(
      value => { if (active) setResult({ key: requestKey, phase: 'ready', value }) },
      error => { if (active) setResult({ key: requestKey, phase: 'error', error: communityError(error) }) },
    )
    return () => { active = false }
  }, [load, requestKey])
  const reload = () => setVersion(value => value + 1)
  return { result: result?.key === requestKey ? result : undefined, reload }
}

function useCommunityAction() {
  const [busy, setBusy] = useState(false)
  async function run(action: () => Promise<unknown>, after?: () => void) {
    setBusy(true)
    try {
      await action()
      after?.()
    } catch (error) {
      toast.error(communityError(error))
    } finally {
      setBusy(false)
    }
  }
  return { busy, run }
}

function Time({ value }: { value: string }) {
  return <time dateTime={value}>{timestamp.format(new Date(value))}</time>
}

function Notice({ children, error, retry }: { children: ReactNode; error?: boolean; retry?: () => void }) {
  return (
    <div className="quiet-surface flex flex-wrap items-center justify-between gap-3 p-5 text-sm text-[var(--app-muted)]" role={error ? 'alert' : 'status'}>
      <span>{children}</span>
      {retry && <Button type="button" variant="outline" size="sm" onClick={retry}>重试</Button>}
    </div>
  )
}

function Pager({ page, more, onChange }: { page: number; more: boolean; onChange: (page: number) => void }) {
  if (page === 1 && !more) return null
  return (
    <nav aria-label="分页" className="flex flex-wrap items-center justify-between gap-2 text-sm text-[var(--app-muted)]">
      <Button type="button" variant="outline" disabled={page === 1} onClick={() => onChange(page - 1)}><ArrowLeft aria-hidden="true" />上一页</Button>
      <span>第 {page} 页</span>
      <Button type="button" variant="outline" disabled={!more} onClick={() => onChange(page + 1)}>下一页<ArrowRight aria-hidden="true" /></Button>
    </nav>
  )
}

function Status({ value }: { value: CommunityStatus | null }) {
  if (!value) return null
  return (
    <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${value === 'pending' ? 'bg-[var(--app-paper-2)] text-[var(--app-muted)]' : 'bg-[var(--app-accent-soft)] text-[var(--app-accent)]'}`}>
      {statusLabels[value]}
    </span>
  )
}

function LessonLink({ path }: { path: string | null }) {
  const lesson = communityLessonLink(path)
  if (!lesson) return null
  return (
    <Link to={lesson.path} className="inline-flex min-h-9 items-center gap-1.5 text-sm text-[var(--app-accent)] hover:underline">
      <BookOpen size={15} aria-hidden="true" />{lesson.label}<ArrowUpRight size={14} aria-hidden="true" />
    </Link>
  )
}

function Contact({ viewer, authorId }: { viewer: Viewer; authorId: string | null }) {
  if (!viewer.messages || !authorId || authorId === viewer.id) return null
  const destination = '/messages?to=' + encodeURIComponent(authorId)
  return (
    <Button variant="ghost" size="sm" asChild>
      <Link to={viewer.id ? destination : '/login?next=' + encodeURIComponent(destination)}>联系作者</Link>
    </Button>
  )
}

function Vote({ post, viewer, onChange }: { post: CommunityPost; viewer: Viewer; onChange: () => void }) {
  const { busy, run } = useCommunityAction()
  const [vote, setVote] = useState({ voted: post.voted, vote_count: post.vote_count })
  const label = vote.voted ? '取消支持' : '支持'
  if (!viewer.id) return <Button type="button" variant="outline" size="sm" asChild><Link to={viewer.login} aria-label={`登录后支持，当前 ${vote.vote_count} 票`}><ArrowUp aria-hidden="true" />{vote.vote_count}</Link></Button>
  return (
    <Button type="button" variant={vote.voted ? 'secondary' : 'outline'} size="sm" disabled={busy}
      aria-label={`${label}，当前 ${vote.vote_count} 票`} aria-pressed={vote.voted}
      onClick={() => void run(async () => {
        setVote(await communityAPI.vote(post.id, !vote.voted))
        onChange()
      })}>
      <ArrowUp aria-hidden="true" />{vote.vote_count}
    </Button>
  )
}

function ReasonAction({ action, title, save, onSaved, maxLength = 500, flag = false }: {
  action: string; title: string; save: (reason: string) => Promise<unknown>; onSaved?: () => void; maxLength?: number; flag?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const { busy, run } = useCommunityAction()
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!reason.trim()) return
    void run(() => save(reason.trim()), () => {
      setOpen(false)
      setReason('')
      onSaved?.()
      toast.success(flag ? '已提交举报' : '已保存处理结果')
    })
  }
  return (
    <Dialog open={open} onOpenChange={next => { if (!busy) setOpen(next) }}>
      <DialogTrigger asChild><Button type="button" variant="ghost" size="sm">{flag && <Flag aria-hidden="true" />}{action}</Button></DialogTrigger>
      <DialogContent className="max-w-[min(calc(100%-2rem),30rem)]">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{flag ? '举报理由仅管理人员可见。' : '处理原因会写入管理记录。'}</DialogDescription>
        <form className="space-y-3" onSubmit={submit}>
          <label className="grid gap-1 text-sm">原因
            <textarea className={fieldClass} required rows={4} maxLength={maxLength} value={reason} onChange={event => setReason(event.target.value)} />
          </label>
          <Button type="submit" disabled={busy || !reason.trim()}>{busy ? '正在提交…' : '确认提交'}</Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function NameEditor({ onSaved }: { onSaved: () => void }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const { busy, run } = useCommunityAction()
  return (
    <Dialog open={open} onOpenChange={next => { if (!busy) setOpen(next) }}>
      <DialogTrigger asChild><Button type="button" size="sm" variant="ghost">设置公开昵称</Button></DialogTrigger>
      <DialogContent className="max-w-[min(calc(100%-2rem),30rem)]">
        <DialogTitle>设置公开昵称</DialogTitle>
        <DialogDescription>昵称会显示在你的帖子和回复旁。</DialogDescription>
        <form className="space-y-3" onSubmit={event => {
          event.preventDefault()
          if (!name.trim() || /[@\p{Cc}]/u.test(name)) return
          void run(() => communityAPI.setName(name.trim()), () => {
            setOpen(false)
            onSaved()
            toast.success('昵称已保存')
          })
        }}>
          <label className="grid gap-1 text-sm">昵称
            <input className={fieldClass} required maxLength={30} value={name} onChange={event => setName(event.target.value)} />
          </label>
          {/[@\p{Cc}]/u.test(name) && <p role="alert" className="text-sm text-[var(--app-alert)]">昵称请使用常用字符，去掉 @ 符号。</p>}
          <Button type="submit" disabled={busy || !name.trim() || /[@\p{Cc}]/u.test(name)}>保存昵称</Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function Composer({ initialKind, initialLesson, onCreated }: {
  initialKind: CommunityKind; initialLesson: string | null; onCreated: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState(initialKind)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [lesson, setLesson] = useState(initialLesson)
  const { busy, run } = useCommunityAction()
  return (
    <Dialog open={open} onOpenChange={next => { if (!busy) setOpen(next) }}>
      <DialogTrigger asChild><Button type="button"><Plus aria-hidden="true" />发帖</Button></DialogTrigger>
      <DialogContent className="max-h-[85dvh] max-w-[min(calc(100%-2rem),34rem)] overflow-y-auto">
        <DialogTitle>发帖</DialogTitle>
        <DialogDescription>聊聊一道题、分享学习方法，或提议一个功能。</DialogDescription>
        <form className="grid gap-3" onSubmit={event => {
          event.preventDefault()
          if (!title.trim() || !body.trim()) return
          void run(async () => { onCreated(await communityAPI.create(kind, title.trim(), body.trim(), lesson)) })
        }}>
          <label className="grid gap-1 text-sm">板块
            <select className={fieldClass} value={kind} onChange={event => setKind(event.target.value === 'suggestion' ? 'suggestion' : 'discussion')}>
              <option value="discussion">学习讨论</option>
              <option value="suggestion">功能建议</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm">标题
            <input className={fieldClass} value={title} onChange={event => setTitle(event.target.value)} required maxLength={100} />
          </label>
          <label className="grid gap-1 text-sm">正文
            <textarea className={fieldClass} rows={5} required maxLength={4000} value={body} onChange={event => setBody(event.target.value)} />
          </label>
          {initialLesson && (
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={!!lesson} onChange={event => setLesson(event.target.checked ? initialLesson : null)} />
                关联当前练习
              </label>
              <LessonLink path={initialLesson} />
            </div>
          )}
          <div><Button type="submit" disabled={busy || !title.trim() || !body.trim()}>{busy ? '正在发布…' : '发布帖子'}</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function Feed({ viewer, market, lesson }: { viewer: Viewer; market: boolean; lesson: string | null }) {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const kind: CommunityKind = params.get('kind') === 'suggestion' ? 'suggestion' : 'discussion'
  const order: CommunityOrder = params.get('order') === 'new' || params.get('order') === 'top'
    ? params.get('order') as CommunityOrder : kind === 'suggestion' ? 'top' : 'new'
  const requestedPage = Number(params.get('page'))
  const page = Number.isInteger(requestedPage) && requestedPage > 0 && requestedPage <= 100_000 ? requestedPage : 1
  const load = useCallback(() => communityAPI.list(kind, order, page), [kind, order, page])
  const { result, reload } = useCommunityLoad(`${viewer.id ?? ''}:${kind}:${order}:${page}`, load)

  function setFilter(key: string, value: string) {
    const next = new URLSearchParams(params)
    next.set(key, value)
    if (key === 'kind') next.delete('order')
    if (key !== 'page') next.delete('page')
    setParams(next)
  }

  return (
    <>
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--app-line)] pb-6">
        <div>
          <h1 className="quiet-display text-4xl sm:text-5xl">学习社区</h1>
          <p className="mt-2 text-sm leading-relaxed text-[var(--app-muted)]">一起讨论练习，分享学习方法，提出你想用的功能。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {market && <Button variant="outline" asChild><Link to="/market"><Store aria-hidden="true" />资料商城</Link></Button>}
          {viewer.id ? (
            <Composer key={`${kind}:${lesson ?? ''}`} initialKind={kind} initialLesson={lesson} onCreated={id => navigate('/community/' + id)} />
          ) : <Button asChild><Link to={viewer.login}>登录发帖</Link></Button>}
        </div>
      </header>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="社区板块" className="inline-flex flex-wrap gap-1 rounded-lg bg-[var(--app-paper-2)] p-1">
          <Button type="button" size="sm" variant={kind === 'discussion' ? 'outline' : 'ghost'} aria-pressed={kind === 'discussion'} onClick={() => setFilter('kind', 'discussion')}><MessageCircle aria-hidden="true" />学习讨论</Button>
          <Button type="button" size="sm" variant={kind === 'suggestion' ? 'outline' : 'ghost'} aria-pressed={kind === 'suggestion'} onClick={() => setFilter('kind', 'suggestion')}><Lightbulb aria-hidden="true" />功能建议</Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {viewer.id && <NameEditor onSaved={reload} />}
          <label className="flex items-center gap-2 text-sm text-[var(--app-muted)]">
            排序
            <select className={fieldClass} value={order} onChange={event => setFilter('order', event.target.value)}>
              <option value="new">最新发布</option><option value="top">支持最多</option>
            </select>
          </label>
        </div>
      </div>
      {lesson && <div className="quiet-surface px-4 py-1"><LessonLink path={lesson} /><span className="ml-2 text-sm text-[var(--app-muted)]">发帖时可带上这项练习</span></div>}
      {viewer.operator && <Button variant="outline" className="w-fit" asChild><Link to="/community?moderation=1"><ShieldCheck aria-hidden="true" />社区管理</Link></Button>}
      {!result ? <Notice>正在加载{labels[kind]}…</Notice> :
        result.phase === 'error' ? <Notice error retry={reload}>{result.error}</Notice> : (
          <>
            {result.value.posts.length === 0 ? <Notice>{page === 1 ? `还没有${labels[kind]}。` : '本页没有帖子。'}</Notice> : (
              <ul className="quiet-surface divide-y divide-[var(--app-line)]">
                {result.value.posts.map(post => (
                  <li key={post.id} className="flex items-start justify-between gap-3 px-4 py-4 sm:gap-5 sm:px-6">
                    <article className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="min-w-0 text-base font-semibold break-words sm:text-lg">
                          <Link className="hover:underline" to={'/community/' + post.id + (kind === 'suggestion' ? '?kind=suggestion' : '')}>{post.title}</Link>
                        </h2>
                        <Status value={post.status} />
                      </div>
                      <p className="mt-1.5 line-clamp-2 break-words text-sm text-[var(--app-muted)]">{post.body}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 break-words text-xs text-[var(--app-muted)]">
                        <span>{post.author_name}</span><Time value={post.created_at} />
                        <span className="inline-flex items-center gap-1"><MessageCircle size={13} aria-hidden="true" />{post.reply_count} 条回复</span>
                      </div>
                      <LessonLink path={post.lesson_path} />
                    </article>
                    <Vote key={`${post.id}:${post.vote_count}:${post.voted}`} post={post} viewer={viewer} onChange={order === 'top' ? reload : () => {}} />
                  </li>
                ))}
              </ul>
            )}
            <Pager page={page} more={result.value.has_more} onChange={value => setFilter('page', String(value))} />
          </>
        )}
    </>
  )
}

function Thread({ postId, viewer }: { postId: string; viewer: Viewer }) {
  const [params] = useSearchParams()
  const [reply, setReply] = useState('')
  const [page, setPage] = useState(1)
  const load = useCallback(() => communityAPI.detail(postId, page), [postId, page])
  const { result, reload } = useCommunityLoad(`${viewer.id ?? ''}:${postId}:${page}`, load)
  const { busy, run } = useCommunityAction()
  const data = result?.phase === 'ready' ? result.value : undefined
  const suggest = data?.post.kind === 'suggestion' || params.get('kind') === 'suggestion'
  return (
    <>
      <Button variant="ghost" className="w-fit px-0" asChild><Link to={suggest ? '/community?kind=suggestion' : '/community'}><ArrowLeft aria-hidden="true" />返回{suggest ? '功能建议' : '学习讨论'}</Link></Button>
      {!result ? <Notice>正在加载帖子…</Notice> : result.phase === 'error' ?
        <Notice error retry={reload}>{result.error}</Notice> : !data ? <Notice>这条帖子已不可用。</Notice> : (
          <>
            <article className="quiet-surface space-y-4 p-5 sm:p-7">
              <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[var(--app-muted)]"><span>{labels[data.post.kind]}</span><Status value={data.post.status} /></div>
              <h1 className="quiet-display text-3xl [overflow-wrap:anywhere] sm:text-4xl">{data.post.title}</h1>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[var(--app-muted)]">
                <span>{data.post.author_name}</span><Time value={data.post.created_at} />
                <Contact viewer={viewer} authorId={data.post.author_id} />
              </div>
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{data.post.body}</p>
              <LessonLink path={data.post.lesson_path} />
              <div className="flex flex-wrap items-center gap-2 border-t border-[var(--app-line)] pt-3">
                <Vote key={`${data.post.id}:${data.post.vote_count}:${data.post.voted}`} post={data.post} viewer={viewer} onChange={() => {}} />
                {viewer.id && <ReasonAction flag action="举报" title="举报帖子" save={reason => communityAPI.report(postId, null, reason)} />}
                {viewer.operator && <ReasonAction action="隐藏帖子" title="隐藏帖子" save={reason => communityAPI.setHidden(postId, null, true, reason)} onSaved={reload} />}
                {viewer.operator && data.post.status && (
                  <label className="flex items-center gap-2 text-sm text-[var(--app-muted)]">
                    更新状态
                    <select className={fieldClass} disabled={busy} value={data.post.status} onChange={event => {
                      const status = event.target.value as CommunityStatus
                      void run(() => communityAPI.setStatus(postId, status), reload)
                    }}>
                      {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </label>
                )}
              </div>
            </article>

            <section className="grid gap-3" aria-labelledby="community-replies-heading">
              <h2 id="community-replies-heading" className="text-lg font-semibold">回复 <span className="text-sm font-normal text-[var(--app-muted)]">{data.post.reply_count}</span></h2>
              {data.replies.length === 0 ? <Notice>{page === 1 ? '还没有回复。' : '本页没有回复。'}</Notice> : (
                <ol className="quiet-surface divide-y divide-[var(--app-line)]">
                  {data.replies.map(item => (
                    <li key={item.id} className="space-y-2 p-4 sm:px-6">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[var(--app-muted)]">
                        <span>{item.author_name}</span><Time value={item.created_at} /><Contact viewer={viewer} authorId={item.author_id} />
                      </div>
                      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{item.body}</p>
                      <div className="flex flex-wrap gap-1">
                        {viewer.id && <ReasonAction flag action="举报" title="举报回复" save={reason => communityAPI.report(postId, item.id, reason)} />}
                        {viewer.operator && <ReasonAction action="隐藏回复" title="隐藏回复" save={reason => communityAPI.setHidden(postId, item.id, true, reason)} onSaved={reload} />}
                      </div>
                    </li>
                  ))}
                </ol>
              )}
              <Pager page={page} more={data.has_more} onChange={setPage} />
              {viewer.id ? (
                <form className="quiet-surface grid gap-3 p-4" onSubmit={event => {
                  event.preventDefault()
                  if (!reply.trim()) return
                  void run(() => communityAPI.reply(postId, reply.trim()), () => {
                    setReply('')
                    const lastPage = Math.ceil((data.post.reply_count + 1) / communityReplyPageSize)
                    if (page === lastPage) reload()
                    else setPage(lastPage)
                    toast.success('回复已发布')
                  })
                }}>
                  <label className="grid gap-1 text-sm font-medium">写回复
                    <textarea className={fieldClass} required rows={3} maxLength={2000} value={reply} onChange={event => setReply(event.target.value)} />
                  </label>
                  <Button className="w-fit" type="submit" disabled={busy || !reply.trim()}>{busy ? '正在发布…' : '发布回复'}</Button>
                </form>
              ) : <Button className="w-fit" variant="outline" asChild><Link to={viewer.login}>登录回复</Link></Button>}
            </section>
          </>
        )}
    </>
  )
}

function Moderation({ viewer }: { viewer: Viewer }) {
  const [tab, setTab] = useState<'open' | 'all' | 'audit'>('open')
  const [page, setPage] = useState(1)
  const load = useCallback(async () => {
    if (tab === 'audit') return { tab, ...await communityAPI.audit(page) }
    return { tab, ...await communityAPI.reports(tab === 'open', page) }
  }, [tab, page])
  const { result, reload } = useCommunityLoad(`${viewer.id ?? ''}:${tab}:${page}`, load)
  return (
    <>
      <Button variant="ghost" className="w-fit px-0" asChild><Link to="/community"><ArrowLeft aria-hidden="true" />返回学习社区</Link></Button>
      <h1 className="quiet-display text-4xl">社区管理</h1>
      <div className="flex flex-wrap gap-2" role="group" aria-label="管理记录类型">
        {(['open', 'all', 'audit'] as const).map(value => (
          <Button key={value} type="button" variant={tab === value ? 'secondary' : 'outline'} size="sm" aria-pressed={tab === value}
            onClick={() => { setTab(value); setPage(1) }}>
            {{ open: '待处理举报', all: '全部举报', audit: '处理记录' }[value]}
          </Button>
        ))}
      </div>
      {!result ? <Notice>正在读取管理记录…</Notice> : result.phase === 'error' ? <Notice error retry={reload}>{result.error}</Notice> : (
        <>
          {result.value.tab === 'audit' ? (
            result.value.entries.length === 0 ? <Notice>暂无处理记录。</Notice> : (
              <ul className="quiet-surface divide-y divide-[var(--app-line)]">
                {result.value.entries.map(entry => (
                  <li key={entry.id} className="space-y-1 p-4 text-sm">
                    <div className="flex flex-wrap items-center gap-2"><strong>{auditLabels[entry.action]}</strong><span className="text-[var(--app-muted)]"><Time value={entry.created_at} /></span></div>
                    <p className="[overflow-wrap:anywhere]">
                      {entry.previous_status && entry.new_status ? `${statusLabels[entry.previous_status]} → ${statusLabels[entry.new_status]}` : entry.reason}
                    </p>
                    <p className="text-xs [overflow-wrap:anywhere] text-[var(--app-muted)]">处理人 {entry.actor_id}</p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button asChild variant="ghost" size="sm"><Link to={'/community/' + entry.post_id}>打开帖子</Link></Button>
                      {entry.target_hidden && <ReasonAction action={entry.reply_id ? '恢复回复' : '恢复帖子'} title="恢复社区内容" save={reason => communityAPI.setHidden(entry.post_id, entry.reply_id, false, reason)} onSaved={reload} />}
                    </div>
                  </li>
                ))}
              </ul>
            )
          ) : result.value.reports.length === 0 ? <Notice>暂无{tab === 'open' ? '待处理的' : ''}举报。</Notice> : (
            <ul className="quiet-surface divide-y divide-[var(--app-line)]">
              {result.value.reports.map(report => (
                <li key={report.id} className="space-y-2 p-4 text-sm sm:p-5">
                  <div className="flex flex-wrap items-center gap-2"><strong className="[overflow-wrap:anywhere]">{report.title}</strong><span className="text-xs text-[var(--app-muted)]">{report.reply_id ? '回复举报' : '帖子举报'} · {reportLabels[report.state]} · <Time value={report.created_at} /></span></div>
                  <p className="line-clamp-3 whitespace-pre-wrap [overflow-wrap:anywhere] text-[var(--app-muted)]">{report.body}</p>
                  <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">举报原因 {report.reason}</p>
                  <div className="flex flex-wrap gap-1">
                    {!report.post_hidden && <Button asChild variant="ghost" size="sm"><Link to={'/community/' + report.post_id}>打开帖子</Link></Button>}
                    <ReasonAction
                      action={`${report.hidden ? '恢复' : '隐藏'}${report.reply_id ? '回复' : '帖子'}`}
                      title={report.hidden ? '恢复社区内容' : '隐藏社区内容'}
                      save={reason => communityAPI.setHidden(report.post_id, report.reply_id, !report.hidden, reason)}
                      onSaved={reload}
                    />
                    {report.state === 'open' && <ReasonAction action="关闭举报" title="关闭举报" save={reason => communityAPI.dismiss(report.id, reason)} onSaved={reload} />}
                    {report.author_id && report.author_id !== viewer.id && (
                      <>
                        <ReasonAction action="限制发言 24 小时" title="限制发言 24 小时" maxLength={400} save={reason => communityAPI.setBan(report.author_id!, new Date(Date.now() + 86_400_000).toISOString(), reason)} />
                        <ReasonAction action="解除发言限制" title="解除发言限制" maxLength={400} save={reason => communityAPI.setBan(report.author_id!, null, reason)} />
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <Pager page={page} more={result.value.has_more} onChange={setPage} />
        </>
      )}
    </>
  )
}

export default function Community() {
  const { postId } = useParams<{ postId: string }>()
  const [params] = useSearchParams()
  const location = useLocation()
  const { user, loading } = useAuth()
  const { result, reload } = useCommunityLoad(user?.id ?? 'anonymous', communityAPI.access)

  let contents: ReactNode
  if (loading || !result) contents = <Notice>正在打开学习社区…</Notice>
  else if (result.phase === 'error') contents = <Notice error retry={reload}>{result.error}</Notice>
  else if (!result.value.enabled) contents = <Notice>学习社区暂未开放。</Notice>
  else {
    const viewer = {
      id: user?.id,
      operator: result.value.operator,
      messages: result.value.messages,
      login: '/login?mode=login&next=' + encodeURIComponent(location.pathname + location.search),
    }
    contents = postId
      ? uuid.test(postId) ? <Thread key={postId} postId={postId} viewer={viewer} /> : <Notice>这条帖子已不可用。<Link className="ml-2 underline" to="/community">返回学习社区</Link></Notice>
      : params.get('moderation') === '1' && viewer.operator ? <Moderation viewer={viewer} />
        : <Feed viewer={viewer} market={result.value.market} lesson={communityLessonLink(params.get('lesson'))?.path ?? null} />
  }

  return <div className="quiet-page max-w-[920px] space-y-5">{contents}</div>
}
