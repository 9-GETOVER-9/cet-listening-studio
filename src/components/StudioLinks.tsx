import { useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Mail, MessageSquare, ShoppingBag } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { supabase } from '@/lib/supabase'
import { useStudioFlag } from '@/lib/studioFlags'

export function StudioLinks({ account = false }: { account?: boolean }) {
  const community = useStudioFlag('community')
  const market = useStudioFlag('market')
  const messages = useStudioFlag('messages')
  if (!community && !market && !(account && messages)) return null
  return <nav aria-label="学习交流与资料" className="flex flex-wrap gap-2">
    {community && <Button asChild variant="outline"><Link to="/community"><MessageSquare aria-hidden="true" />学习社区</Link></Button>}
    {market && <Button asChild variant="outline"><Link to={account ? '/market?tab=points' : '/market'}><ShoppingBag aria-hidden="true" />{account ? '积分与我的资料' : '积分商城'}</Link></Button>}
    {account && messages && <Button asChild variant="outline"><Link to="/messages"><Mail aria-hidden="true" />我的私信</Link></Button>}
  </nav>
}

export function StudioDiscussionLink({ lesson }: { lesson: string }) {
  const enabled = useStudioFlag('community')
  if (!enabled) return null
  return <Button asChild size="sm" variant="ghost" className="shrink-0">
    <Link to={`/community?${new URLSearchParams({ lesson })}`}>讨论这节课</Link>
  </Button>
}

export function StudioNickname({ userId }: { userId: string }) {
  const enabled = useStudioFlag('community')
  if (!enabled) return null
  return <StudioNicknameForm key={userId} />
}

function StudioNicknameForm() {
  const [name, setName] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  async function save(event: FormEvent) {
    event.preventDefault()
    if (sending.current) return
    sending.current = true
    setBusy(true)
    setStatus('')
    try {
      const { error } = await supabase.rpc('studio_set_display_name', { p_display_name: name })
      setStatus(error ? error.message : '公开昵称已保存。')
    } catch {
      setStatus('昵称暂未保存，请重试。')
    } finally {
      sending.current = false
      setBusy(false)
    }
  }
  return <form onSubmit={event => void save(event)} className="quiet-surface flex flex-wrap items-end gap-3 p-4">
    <label className="grid min-w-0 flex-1 gap-1 text-sm">
      社区公开昵称
      <input className="min-w-0 rounded-lg border border-[var(--app-line)] bg-white p-2" value={name} onChange={event => setName(event.target.value)} maxLength={30} required />
    </label>
    <Button disabled={busy || !name.trim()} variant="outline">保存昵称</Button>
    {status && <p role="status" className="basis-full text-sm">{status}</p>}
  </form>
}
