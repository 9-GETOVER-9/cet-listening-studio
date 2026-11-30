import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { FileUp, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { fetchMarketAdminCatalog, saveMarketProduct, uploadMarketPdf } from '@/lib/studioMarket'
import type { MarketAdminProduct, MarketProductStatus } from '@/lib/studioMarket'
import { parseMarketPrices } from '@/lib/studioMarketPrices'

const statusLabels: Record<MarketProductStatus, string> = {
  draft: '草稿',
  published: '已上架',
  unpublished: '已下架',
}

const formField = 'grid gap-1.5 text-sm font-medium'
const textareaClass = 'min-h-24 w-full rounded-md border border-[var(--app-line)] bg-transparent p-3 text-base'
const newProduct = (): MarketAdminProduct => ({
  id: crypto.randomUUID(),
  title: '',
  description: '',
  preview_text: '',
  price_points: null,
  price_cents: null,
  status: 'draft',
  has_pdf: false,
  updated_at: '',
})

function ProductEditor({ product, onClose, onSaved }: {
  product: MarketAdminProduct
  onClose: () => void
  onSaved: () => void
}) {
  const [title, setTitle] = useState(product.title)
  const [description, setDescription] = useState(product.description)
  const [preview, setPreview] = useState(product.preview_text)
  const [points, setPoints] = useState(product.price_points?.toString() ?? '')
  const [money, setMoney] = useState(product.price_cents === null ? '' : (product.price_cents / 100).toFixed(2))
  const [status, setStatus] = useState(product.status)
  const [file, setFile] = useState<File | null>(null)
  const [pdfKey, setPdfKey] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (pending.current) return
    pending.current = true
    setError('')
    setBusy(true)
    try {
      const { pricePoints, priceCents } = parseMarketPrices(points, money)
      if (title.trim() === '') throw new Error('请输入资料标题')
      if (status === 'published') {
        if (!file && !product.has_pdf) throw new Error('请先上传 PDF')
        if (preview.trim() === '') throw new Error('请填写能公开展示的预览节选')
        if (pricePoints === null && priceCents === null) throw new Error('请至少填写一种价格')
      }
      let uploadedKey = pdfKey
      if (file && !uploadedKey) {
        uploadedKey = await uploadMarketPdf(file)
        setPdfKey(uploadedKey)
      }
      await saveMarketProduct({
        ...product,
        title: title.trim(),
        description: description.trim(),
        preview_text: preview.trim(),
        price_points: pricePoints,
        price_cents: priceCents,
        status,
      }, uploadedKey)
      onSaved()
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : '保存失败，请重试')
    } finally {
      setBusy(false)
      pending.current = false
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !pending.current) onClose() }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-2xl overflow-y-auto" aria-describedby="market-editor-description">
      <header className="pr-5">
        <DialogTitle>{product.updated_at ? '编辑资料' : '添加资料'}</DialogTitle>
        <p id="market-editor-description" className="mt-2 text-sm text-[var(--app-muted)]">
          预览节选公开展示。原始 PDF 仅向已获得资料的账号提供下载。
        </p>
      </header>
      <form className="grid min-w-0 gap-4" onSubmit={submit}>
        <fieldset disabled={busy} className="grid min-w-0 gap-4">
          <label className={formField}>资料标题
            <Input value={title} onChange={event => setTitle(event.target.value)} maxLength={120} required />
          </label>
          <label className={formField}>资料简介
            <textarea value={description} onChange={event => setDescription(event.target.value)} maxLength={4000} className={textareaClass} />
          </label>
          <label className={formField}>预览节选
            <textarea value={preview} onChange={event => setPreview(event.target.value)} maxLength={6000} className={textareaClass} />
          </label>
          <label className={formField}>PDF 文件（最多 25 MB）
            <input type="file" accept="application/pdf,.pdf" className="file:mr-3 file:rounded-md file:border file:border-[var(--app-line)] file:bg-[var(--app-paper)] file:px-3 file:py-1.5" onChange={event => {
              setFile(event.target.files?.[0] ?? null)
              setPdfKey(null)
            }} />
            {product.has_pdf && !file && <span className="text-xs font-normal text-[var(--app-muted)]">已上传 PDF，可选择新文件替换。</span>}
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={formField}>积分价格
              <Input inputMode="numeric" value={points} onChange={event => setPoints(event.target.value)} placeholder="留空即关闭积分兑换" />
            </label>
            <label className={formField}>微信支付金额（元）
              <Input inputMode="decimal" value={money} onChange={event => setMoney(event.target.value)} placeholder="留空即关闭微信购买" />
            </label>
          </div>
          <label className={formField}>上架状态
            <select className="h-10 rounded-md border border-[var(--app-line)] bg-[var(--app-surface)] px-3" value={status} onChange={event => setStatus(event.target.value as MarketProductStatus)}>
              {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        </fieldset>
        {error && <p role="alert" className="text-sm text-[var(--app-alert)]">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" disabled={busy}><FileUp aria-hidden />{busy ? '保存中…' : '保存资料'}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

export default function StudioMarketAdmin({ onChange }: { onChange: () => void }) {
  const [revision, setRevision] = useState(0)
  const [products, setProducts] = useState<MarketAdminProduct[] | null>(null)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<MarketAdminProduct | null>(null)

  useEffect(() => {
    let active = true
    void fetchMarketAdminCatalog().then(rows => {
      if (!active) return
      setProducts(rows)
      setError('')
    }, issue => {
      if (active) setError(issue instanceof Error ? issue.message : '读取资料失败')
    })
    return () => { active = false }
  }, [revision])

  return <section className="quiet-surface px-4 py-5 sm:p-6" aria-labelledby="market-admin-title">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 id="market-admin-title" className="quiet-display text-2xl">资料管理</h2>
      <Button onClick={() => setEditing(newProduct())}><Plus aria-hidden />添加资料</Button>
    </div>
    {error && <div className="mt-4 flex flex-wrap items-center gap-3">
      <p role="alert" className="text-sm text-[var(--app-alert)]">{error}</p>
      <Button variant="outline" onClick={() => setRevision(value => value + 1)}>重试</Button>
    </div>}
    {!error && !products && <p role="status" className="mt-4 text-sm text-[var(--app-muted)]">正在读取资料…</p>}
    {products?.length === 0 && <p className="mt-4 text-sm text-[var(--app-muted)]">还没有添加资料。</p>}
    {!!products?.length && <ul className="mt-3 divide-y divide-[var(--app-line)]">
      {products.map(product => <li key={product.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
        <div className="min-w-0">
          <p className="font-medium break-words">{product.title}</p>
          <p className="text-sm text-[var(--app-muted)]">{statusLabels[product.status]} · {product.has_pdf ? '已上传 PDF' : '待上传 PDF'}</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => setEditing(product)} aria-label={`编辑 ${product.title}`}>编辑</Button>
      </li>)}
    </ul>}
    {editing && <ProductEditor key={editing.id} product={editing} onClose={() => setEditing(null)} onSaved={() => {
      setEditing(null)
      setRevision(value => value + 1)
      onChange()
    }} />}
  </section>
}
