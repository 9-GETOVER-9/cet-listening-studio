import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { BookOpen, Download, FileText } from 'lucide-react'
import StudioCashCheckout from '@/components/StudioCashCheckout'
import StudioCashOrders from '@/components/StudioCashOrders'
import StudioMarketAdmin from '@/components/studio-market/StudioMarketAdmin'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useAuth } from '@/hooks/useAuth'
import {
  canManageMarket,
  claimStudioDailyPoint,
  downloadMarketPdf,
  fetchMarketAccount,
  fetchMarketCatalog,
  redeemMarketProduct,
} from '@/lib/studioMarket'
import type { MarketAccount, MarketProduct } from '@/lib/studioMarket'

const shanghaiDate = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Shanghai',
})

const tabs = [
  { value: 'catalog', label: '选资料' },
  { value: 'library', label: '我的资料' },
  { value: 'points', label: '积分记录' },
  { value: 'orders', label: '微信订单' },
]

function marketLoginLink(returnPath: string) {
  return `/login?mode=login&next=${encodeURIComponent(returnPath)}`
}

function useMarketRequest<T>(operation: () => Promise<T>, revision: number, enabled = true) {
  const [state, setState] = useState<{ data?: T; error?: Error }>({})
  useEffect(() => {
    if (!enabled) return
    let active = true
    void operation().then(data => {
      if (active) setState({ data })
    }, issue => {
      if (active) setState({ error: issue instanceof Error ? issue : new Error('暂时无法读取，请重试') })
    })
    return () => { active = false }
  }, [operation, revision, enabled])
  return state
}

function MarketNotice({ message, action, loading, error }: {
  message: string
  action?: React.ReactNode
  loading?: boolean
  error?: boolean
}) {
  return <div className="quiet-surface flex min-h-32 flex-col items-start justify-center gap-3 p-5 sm:p-6">
    <p role={loading ? 'status' : error ? 'alert' : undefined} className={error ? 'text-sm text-[var(--app-alert)]' : 'text-sm text-[var(--app-muted)]'}>{message}</p>
    {action}
  </div>
}

function ProductPrices({ product }: { product: MarketProduct }) {
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-semibold text-[var(--app-accent)] tabular-nums">
    {product.price_points !== null && <span>{product.price_points} 积分</span>}
    {product.price_cents !== null && <span>¥{(product.price_cents / 100).toFixed(2)}</span>}
  </div>
}

function PdfDownloadButton({ productId }: { productId: string }) {
  const [state, setState] = useState({ busy: false, error: '' })
  const pending = useRef(false)

  async function download() {
    if (pending.current) return
    pending.current = true
    setState({ busy: true, error: '' })
    try {
      await downloadMarketPdf(productId)
      setState({ busy: false, error: '' })
    } catch (issue) {
      setState({ busy: false, error: issue instanceof Error ? issue.message : '下载失败，请重试' })
    } finally {
      pending.current = false
    }
  }

  return <div className="grid justify-items-start gap-2">
    <Button onClick={() => void download()} disabled={state.busy} variant="outline">
      <Download aria-hidden />{state.busy ? '正在生成链接…' : '下载 PDF'}
    </Button>
    {state.error && <p role="alert" className="text-sm text-[var(--app-alert)]">{state.error}</p>}
  </div>
}

function MaterialDetails({ product, account, signedIn, cashEnabled, loginLink, onClose, onChange, onPurchase }: {
  product: MarketProduct
  account?: MarketAccount
  signedIn: boolean
  cashEnabled: boolean
  loginLink: string
  onClose: () => void
  onChange: () => void
  onPurchase: () => void
}) {
  const [redeeming, setRedeeming] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  const owned = account?.library.some(item => item.product_id === product.id)
  const pricePoints = product.price_points
  const pointsSufficient = account && pricePoints !== null && account.balance >= pricePoints

  async function redeem() {
    if (pricePoints === null || !pointsSufficient || pending.current) return
    pending.current = true
    setRedeeming(true)
    setError('')
    try {
      await redeemMarketProduct(product.id, pricePoints)
      onPurchase()
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : '兑换失败，请重试')
      onChange()
    } finally {
      pending.current = false
      setRedeeming(false)
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !pending.current) onClose() }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-2xl overflow-y-auto" aria-describedby="market-detail-description">
      <header className="pr-6">
        <DialogTitle className="quiet-display text-2xl leading-tight break-words sm:text-3xl">{product.title}</DialogTitle>
        <DialogDescription id="market-detail-description" className="mt-3 whitespace-pre-wrap break-words leading-6">{product.description || 'PDF 学习资料'}</DialogDescription>
      </header>
      <section aria-labelledby="market-preview-title" className="min-w-0 rounded-[var(--app-radius)] border border-[var(--app-line)] bg-[var(--app-paper)] p-4 sm:p-5">
        <h3 id="market-preview-title" className="font-semibold text-[var(--app-accent)]">资料预览</h3>
        <p tabIndex={0} className="mt-2 max-h-[44vh] overflow-y-auto text-sm leading-7 whitespace-pre-wrap break-words">{product.preview_text}</p>
      </section>
      {owned ? <PdfDownloadButton productId={product.id} /> : <>
        <ProductPrices product={product} />
        {!signedIn ? <Button asChild className="w-fit"><Link to={loginLink}>登录后获取资料</Link></Button> : <>
          <div className="flex flex-wrap items-center gap-3">
            {pricePoints !== null && <Button onClick={() => void redeem()} disabled={redeeming || !pointsSufficient} variant={cashEnabled && product.price_cents !== null ? 'outline' : 'default'}>
              {redeeming ? '兑换中…' : `用 ${pricePoints} 积分兑换`}
            </Button>}
            {cashEnabled && product.price_cents !== null && account && <StudioCashCheckout
              productId={product.id}
              priceCents={product.price_cents}
              onPaid={onPurchase}
            />}
          </div>
          {pricePoints !== null && account && <p className="text-sm text-[var(--app-muted)]">可用积分 {account.balance}{pointsSufficient ? '' : ' · 余额不足'}</p>}
          {!cashEnabled && product.price_cents !== null && <p className="text-sm text-[var(--app-muted)]">微信购买暂未开放。</p>}
          {!account && <p className="text-sm text-[var(--app-muted)]">读取账号信息后即可获取资料。</p>}
          {error && <p role="alert" className="text-sm text-[var(--app-alert)]">{error}</p>}
        </>}
      </>}
    </DialogContent>
  </Dialog>
}

function Wallet({ account, onClaim }: { account: MarketAccount; onClaim: () => Promise<void> }) {
  const [claiming, setClaiming] = useState(false)
  const [claimError, setClaimError] = useState('')
  async function recover() {
    if (claiming) return
    setClaiming(true)
    setClaimError('')
    try { await onClaim() }
    catch (error) { setClaimError(error instanceof Error ? error.message : '积分暂未到账，请重试。') }
    finally { setClaiming(false) }
  }
  return <div className="grid gap-4">
    <section className="quiet-surface flex flex-wrap items-center justify-between gap-4 p-5 sm:p-6" aria-labelledby="market-balance-title">
      <div>
        <h2 id="market-balance-title" className="text-sm font-medium text-[var(--app-muted)]">可用积分</h2>
        <p className="quiet-display mt-2 text-4xl tabular-nums">{account.balance}</p>
      </div>
      <div>
        <p className="text-sm text-[var(--app-muted)]">{account.checked_in_today ? '今日签到已入账' : '每日签到可领取 1 积分（北京时间）'}</p>
        {!account.checked_in_today && <div className="mt-2 flex flex-wrap gap-2">
          <Button asChild size="sm" variant="outline"><Link to="/profile">去个人中心签到</Link></Button>
          <Button type="button" size="sm" variant="ghost" disabled={claiming} onClick={() => { void recover() }}>补领今日签到积分</Button>
        </div>}
        {claimError && <p role="alert" className="mt-2 text-sm">{claimError}</p>}
      </div>
    </section>
    <section className="quiet-surface p-5 sm:p-6" aria-labelledby="market-ledger-title">
      <h2 id="market-ledger-title" className="quiet-display text-2xl">积分流水</h2>
      {account.ledger.length === 0 ? <p className="mt-3 text-sm text-[var(--app-muted)]">还没有积分记录。</p> :
        <ul className="mt-3 divide-y divide-[var(--app-line)]">
          {account.ledger.map(entry => <li key={entry.id} className="flex items-center justify-between gap-3 py-3 text-sm">
            <div className="min-w-0">
              <p className="break-words">{entry.kind === 'daily_check_in' ? '每日签到' : `兑换 · ${entry.title ?? '资料'}`}</p>
              <time className="text-xs text-[var(--app-muted)]" dateTime={entry.claim_date ?? entry.created_at}>
                {shanghaiDate.format(new Date(entry.created_at))}
              </time>
            </div>
            <span className="shrink-0 font-semibold text-[var(--app-accent)] tabular-nums">{entry.delta > 0 ? '+' : ''}{entry.delta}</span>
          </li>)}
        </ul>}
    </section>
  </div>
}

function Library({ account, onBrowse }: { account: MarketAccount; onBrowse: () => void }) {
  if (account.library.length === 0) return <MarketNotice message="你取得的资料会保存在这里。"
    action={<Button variant="outline" onClick={onBrowse}>浏览资料</Button>} />

  return <ul aria-label="已获得的资料" className="grid gap-3">
    {account.library.map(item => <li key={item.product_id} className="quiet-surface flex flex-col items-start justify-between gap-4 p-5 sm:flex-row sm:items-center">
      <div className="min-w-0">
        <h2 className="font-semibold break-words">{item.title}</h2>
        {item.description && <p className="mt-1 line-clamp-2 text-sm break-words text-[var(--app-muted)]">{item.description}</p>}
        <p className="mt-2 text-xs text-[var(--app-muted)]">{item.source === 'points' ? '积分兑换' : '微信购买'} · {shanghaiDate.format(new Date(item.created_at))}</p>
      </div>
      <PdfDownloadButton productId={item.product_id} />
    </li>)}
  </ul>
}

function MarketContent({ signedIn, authLoading }: { signedIn: boolean; authLoading: boolean }) {
  const [search, setSearch] = useSearchParams()
  const [revision, setRevision] = useState(0)
  const [notice, setNotice] = useState('')
  const catalog = useMarketRequest(fetchMarketCatalog, revision)
  const account = useMarketRequest(fetchMarketAccount, revision, signedIn)
  const capability = useMarketRequest(canManageMarket, revision, signedIn)
  const requestedTab = search.get('tab')
  const isOperator = capability.data === true
  const activeTab = tabs.some(tab => tab.value === requestedTab) || (requestedTab === 'manage' && isOperator)
    ? requestedTab ?? 'catalog'
    : 'catalog'
  const productId = search.get('material')
  const detail = activeTab === 'catalog' ? catalog.data?.products.find(product => product.id === productId) : undefined

  function refresh() {
    setRevision(value => value + 1)
  }

  function showTab(tab: string) {
    setNotice('')
    setSearch(tab === 'catalog' ? {} : { tab })
  }

  function onMaterialPurchase() {
    setSearch({ tab: 'library' }, { replace: true })
    setNotice('资料已加入我的资料。')
    refresh()
  }

  const accountError = <MarketNotice message={account.error?.message ?? '读取账户信息失败'} error
    action={<Button onClick={refresh} variant="outline">重试</Button>} />

  function requireAccount(tab: string, content: (data: MarketAccount) => React.ReactNode) {
    if (authLoading) return <MarketNotice message="正在读取登录状态…" loading />
    if (!signedIn) return <MarketNotice message="登录后即可查看。"
      action={<Button asChild><Link to={marketLoginLink(`/market?tab=${tab}`)}>登录账号</Link></Button>} />
    if (account.error) return accountError
    return account.data ? content(account.data) : <MarketNotice message="正在读取账号信息…" loading />
  }

  return <main className="quiet-page">
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="quiet-display text-[clamp(1.9rem,4vw,2.75rem)]">资料商城</h1>
        <p className="mt-2 text-sm text-[var(--app-muted)]">预览学习资料，兑换或购买完整 PDF。</p>
      </div>
      {account.data && <Button onClick={() => showTab('points')} size="sm" variant="outline" className="tabular-nums">{account.data.balance} 积分</Button>}
    </header>

    <Tabs value={activeTab} onValueChange={showTab} activationMode="manual" className="min-w-0">
      <TabsList aria-label="资料商城栏目" className="h-auto max-w-full flex-wrap justify-start gap-1 p-1">
        {tabs.map(tab => <TabsTrigger key={tab.value} value={tab.value}>{tab.label}</TabsTrigger>)}
        {isOperator && <TabsTrigger value="manage">管理资料</TabsTrigger>}
      </TabsList>
      <div className="mt-4">
        {notice && <p role="status" className="mb-4 rounded-md bg-[var(--app-accent-soft)] px-4 py-3 text-sm">{notice}</p>}
        <TabsContent value="catalog">
          {catalog.error ? <MarketNotice message={catalog.error.message} error action={<Button onClick={refresh} variant="outline">重试</Button>} /> :
            !catalog.data ? <MarketNotice message="正在读取商城…" loading /> :
              !catalog.data.enabled ? <MarketNotice message="资料商城暂未开放。已获得的资料仍可在「我的资料」下载。"
                action={<Button onClick={() => showTab('library')} variant="outline"><BookOpen aria-hidden />我的资料</Button>} /> :
                catalog.data.products.length === 0 ? <MarketNotice message="目前没有已上架的资料。" /> :
                  <ul aria-label="已上架资料" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {catalog.data.products.map(product => {
                      const owned = account.data?.library.some(item => item.product_id === product.id)
                      return <li key={product.id} className="quiet-surface flex min-w-0 flex-col gap-4 p-5">
                        <div className="flex items-start gap-3">
                          <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-[var(--app-accent-soft)] text-[var(--app-accent)]"><FileText size={17} aria-hidden /></div>
                          <div className="min-w-0">
                            <h2 className="font-semibold leading-snug break-words">{product.title}</h2>
                            <p className="mt-1 text-xs text-[var(--app-muted)]">PDF{owned ? ' · 已获得' : ''}</p>
                          </div>
                        </div>
                        {product.description && <p className="line-clamp-3 text-sm leading-6 break-words text-[var(--app-muted)]">{product.description}</p>}
                        <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
                          <ProductPrices product={product} />
                          <Button onClick={() => setSearch({ material: product.id }, { replace: true })} size="sm" variant="outline" aria-label={`查看 ${product.title}`}>查看资料</Button>
                        </div>
                      </li>
                    })}
                  </ul>}
          {productId && catalog.data?.enabled && !detail && <p role="status" className="mt-4 text-sm text-[var(--app-muted)]">此资料目前未上架。</p>}
          {detail && <MaterialDetails
            key={detail.id}
            product={detail}
            account={account.data}
            signedIn={signedIn}
            cashEnabled={catalog.data?.cash_enabled === true}
            loginLink={marketLoginLink(`/market?material=${detail.id}`)}
            onClose={() => setSearch({}, { replace: true })}
            onChange={refresh}
            onPurchase={onMaterialPurchase}
          />}
        </TabsContent>
        <TabsContent value="library">{requireAccount('library', data => <Library account={data} onBrowse={() => showTab('catalog')} />)}</TabsContent>
        <TabsContent value="points">{requireAccount('points', data => <Wallet account={data} onClaim={async () => {
          await claimStudioDailyPoint()
          refresh()
        }} />)}</TabsContent>
        <TabsContent value="orders">{authLoading ? <MarketNotice message="正在读取登录状态…" loading /> : signedIn ? <StudioCashOrders /> : requireAccount('orders', () => null)}</TabsContent>
        {isOperator && <TabsContent value="manage"><StudioMarketAdmin onChange={refresh} /></TabsContent>}
      </div>
    </Tabs>
  </main>
}

export default function StudioMarket() {
  const { user, loading } = useAuth()
  return <MarketContent key={user?.id ?? 'guest'} signedIn={Boolean(user)} authLoading={loading} />
}
