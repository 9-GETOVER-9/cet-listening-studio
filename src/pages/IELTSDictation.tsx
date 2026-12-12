import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Check, ClipboardList, Headphones, Pencil, RotateCcw, Volume2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { StudioDiscussionLink } from '@/components/StudioLinks'
import { IELTSWalkman } from '@/components/IELTSWalkman'
import { IELTSHistory } from '@/components/IELTSHistory'
import { IELTSFrequencyReview } from '@/components/IELTSFrequencyReview'
import { IELTSNotesLibrary } from '@/components/IELTSNotesLibrary'
import { IELTSWordNotes } from '@/components/IELTSWordNotes'
import { useIELTSFrequencyProgress } from '@/hooks/useIELTSFrequencyProgress'
import { useIELTSAnnotations } from '@/hooks/useIELTSAnnotations'
import { useAuth } from '@/hooks/useAuth'
import { useAccountFrequencyImport } from '@/hooks/useAccountFrequencyImport'
import { FrequencyTestImport } from '@/components/FrequencyTestImport'
import { projectImportedProgress } from '@/lib/frequencyImport'
import { AudioTimeTracker, getListeningOwner } from '@/lib/audioTimeTracker'
import { createIELTSHistorySession, saveIELTSHistory, type IELTSHistorySession } from '@/lib/ieltsHistory'
import { checkSpelling, summarizeResults, type IELTSCard, type IELTSCorpus } from '@/lib/ieltsDictation'
import { emptyFrequencyRetry, frequencyRetryReducer, parseFrequencyShortcut } from '@/lib/ieltsFrequencyRetry'
import { FREQUENCY_REASON_LABELS, saveFrequencyOutcome, summarizeFrequencyChapters, type FrequencyReason } from '@/lib/ieltsFrequencyProgress'
import { resolveFrequencyAnnotation, saveFrequencyAnnotation } from '@/lib/ieltsAnnotations'
import { readDictationSession, saveDictationSession, type SavedDictationSession } from '@/lib/ieltsSession'
import { saveLearningResume } from '@/lib/accountSync'
import { Rating } from '@/types'
import { resolveIELTSEntry } from '@/lib/ieltsEntry'
import { createInitialFSRSState } from '@/lib/fsrsScheduler'
import { listIELTSReviewProgress, migrateLegacyFrequencyProgress, previewIELTSReview, readIELTSReviewSession, recordIELTSReview, saveIELTSReviewSession, summarizeIELTSReviews, type IELTSReviewModule, type IELTSReviewProgress } from '@/lib/ieltsReview'

const CHAPTERS = [3, 4, 5, 8, 11]
const FREQUENCY_CHAPTERS = [1, 2, 3, 4, 5, 6, 7, 8]
const REVIEW_RATINGS: Array<{ rating: Rating; label: string }> = [
  { rating: Rating.Again, label: '重来' }, { rating: Rating.Hard, label: '困难' },
  { rating: Rating.Good, label: '良好' }, { rating: Rating.Easy, label: '简单' },
]
const panel = 'quiet-surface p-5 md:p-8'
const setupPanel = 'quiet-surface min-w-0 space-y-4 p-4 sm:p-5'
const setupButton = 'h-auto min-h-11 whitespace-normal'
const selectField = 'mt-1 min-h-11 w-full rounded-lg border border-[var(--app-line)] bg-[var(--app-surface)] px-3'
const sectionOrder = new Intl.Collator('zh-CN', { numeric: true })
function formatIELTSInterval(due: Date) {
  const minutes = Math.max(1, Math.ceil((due.getTime() - Date.now()) / 60_000))
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.ceil(minutes / 60)
  return hours < 24 ? `${hours} 小时` : `${Math.ceil(hours / 24)} 天`
}

export default function IELTSDictation() {
  const { user, loading: authLoading } = useAuth()
  const owner = user?.id ?? 'guest'
  const [params] = useSearchParams()
  const entry = resolveIELTSEntry(params)
  const book = entry.book
  const [restored, setRestored] = useState<{ owner: string; book: string; saved: SavedDictationSession | null } | null>(null)
  useEffect(() => {
    if (authLoading) return
    let active = true
    void readDictationSession(owner, book).then(saved => { if (active) setRestored({ owner, book, saved }) }).catch(() => { if (active) setRestored({ owner, book, saved: null }) })
    return () => { active = false }
  }, [authLoading, owner, book])
  if (authLoading) return <div className="quiet-page" role="status">正在准备学习记录…</div>
  if (restored?.owner !== owner || restored.book !== book) return <div className="quiet-page" role="status">正在恢复听写进度…</div>
  return <IELTSStudy key={`${owner}:${book}:${entry.mode}`} owner={owner} restored={entry.resume ? restored.saved : null} />
}
const BOOK_TITLES = { wanglu: '王陆雅思语料库', frequency: '雅思高频语料库' }
function IELTSStudy({owner,restored}:{owner:string;restored:SavedDictationSession|null}) {
  const [sourceParams] = useSearchParams()
  const { book, mode: entryMode } = resolveIELTSEntry(sourceParams)
  const authLoading = false
  const [roundCards,setRoundCards] = useState(new Map<string,IELTSCard>(restored?.cards.map(card => [card.id, card])))
  const localFrequency = useIELTSFrequencyProgress(owner)
  const [questionReason, setQuestionReason] = useState<FrequencyReason | undefined>(undefined)
  const [questionSaving, setQuestionSaving] = useState(false)
  const [questionSaveError, setQuestionSaveError] = useState('')
  const [sessionSaveFailed, setSessionSaveFailed] = useState(false)
  const [sessionSaveAttempt, setSessionSaveAttempt] = useState(0)
  const [reviewProgress, setReviewProgress] = useState<IELTSReviewProgress[]>([])
  const [reviewLoadedModule, setReviewLoadedModule] = useState('')
  const [reviewQueueMode, setReviewQueueMode] = useState<'all' | 'due' | 'new'>('all')
  const questionSavingRef = useRef(false)
  const confirmedFrequencyIdsRef = useRef(new Set<string>())
  const mountedRef = useRef(true)
  const [rate, setRate] = useState(restored?.rate ?? 1)
  const sessionRef = useRef<IELTSHistorySession | null>(restored?.history ?? null)
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saved' | 'failed'>('idle')
  const [saveAttempt, setSaveAttempt] = useState(0)
  const [corpus, setCorpus] = useState<IELTSCorpus | null>(null)
  const [chineseIndex,setChineseIndex] = useState<IELTSCard[]>([])
  const [indexError,setIndexError]=useState('')
  const accountImport = useAccountFrequencyImport(owner, book === 'frequency')
  const frequency = { ...localFrequency, progress: useMemo(() => projectImportedProgress(localFrequency.progress, accountImport.model?.rows ?? []), [localFrequency.progress, accountImport.model]) }
  const personalChinese = useMemo(() => new Map(accountImport.model?.cards.map(card => [card.id, card])), [accountImport.model])
  const [mode, setMode] = useState<'dictation' | 'assessment' | 'walkman' | 'notes'>(() =>
    (restored?.state.delayedFeedback || (!restored && sourceParams.get('mode') === 'assessment')) ? 'assessment' : entryMode)
  const [reviewImported, setReviewImported] = useState(() => book === 'frequency' && entryMode === 'walkman')
  const annotations = useIELTSAnnotations(owner, book === 'frequency')
  const chapters = book === 'frequency' ? FREQUENCY_CHAPTERS : CHAPTERS
  const groupName = (value: number) => book === 'frequency' ? `Unit ${value}` : `第 ${value} 章`
  const bookTitle = BOOK_TITLES[book]
  const [loadError, setLoadError] = useState('')
  const [reload, setReload] = useState(0)
  const [chapter, setChapter] = useState(() => {
    if (restored) return restored.chapter
    const value = Number(sourceParams.get('chapter'))
    return chapters.includes(value) ? value : book === 'frequency' ? 1 : 3
  })
  const [section, setSection] = useState(restored?.section ?? sourceParams.get('section') ?? 'all')
  const scopeTouched = useRef(!!restored)
  const [limit, setLimit] = useState(restored?.limit ?? (['10','20','50','all'].includes(sourceParams.get('limit') || '') ? sourceParams.get('limit')! : '20'))
  const [state, dispatch] = useReducer(frequencyRetryReducer, restored?.state ?? emptyFrequencyRetry)
  const [audioError, setAudioError] = useState('')
  const [playing, setPlaying] = useState(false)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const trackerRef = useRef<AudioTimeTracker | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const formRef = useRef<HTMLFormElement | null>(null)
  const answerComposingRef = useRef(false)
  const reviewModule: IELTSReviewModule = book === 'frequency' ? 'frequency' : 'wanglu'
  useEffect(() => {
    if (!state.queue.length) return
    let cancelled = false
    void saveDictationSession({ owner, book, chapter, section, limit, rate, state, cards: [...roundCards.values()], history: sessionRef.current, updatedAt: Date.now() })
      .then(() => { if (!cancelled) setSessionSaveFailed(false) })
      .catch(() => { if (!cancelled) setSessionSaveFailed(true) })
    void saveLearningResume(owner, `/ielts/listening?source=${book}&chapter=${chapter}&section=${encodeURIComponent(section)}`)
    return () => { cancelled = true }
  }, [owner, book, chapter, section, limit, rate, state, roundCards, sessionSaveAttempt])

  useEffect(()=>{
    const controller=new AbortController()
    fetch('/data/ielts-chinese-audio-v1.json',{signal:controller.signal}).then(async r=>{
      if(!r.ok)throw new Error('中文音频索引加载失败')
      const data=await r.json();if(!Array.isArray(data.cards)||!data.cards.length)throw new Error('中文音频索引无效')
      if(!controller.signal.aborted){setChineseIndex(data.cards);setIndexError('')}
    }).catch(()=>{if(!controller.signal.aborted)setIndexError('中文配音索引加载失败，请重新加载。')})
    return()=>controller.abort()
  },[reload])

  useEffect(() => {
    const controller = new AbortController()
    const path=book==='wanglu'?'/data/ielts-corpus-v1.json':'/data/ielts-high-frequency-v1.json'
    fetch(path, { signal: controller.signal, cache: 'no-cache' }).then(async response => {
      if (!response.ok) throw new Error('语料加载失败')
      const data: IELTSCorpus = await response.json()
      if (controller.signal.aborted) return
      const expected = book === 'frequency' ? [1,2,3,4,5,6,7,8] : CHAPTERS
      if (!data.cards?.length || !expected.every(ch => data.cards.some(card => card.chapter === ch))) throw new Error('章节数据不完整')
      setCorpus(data)
      setLoadError('')
    }).catch(error => {
      if (!controller.signal.aborted) setLoadError(error.message || '语料加载失败，请重试')
    })
    return () => controller.abort()
  }, [reload, book])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      trackerRef.current?.dispose()
      const audio = audioRef.current
      if (audio) { audio.onended = null; audio.onerror = null; audio.pause() }
      audioRef.current = null
    }
  }, [])

  const byId = useMemo(() => state.queue.length ? roundCards : new Map(corpus?.cards.map(card => [card.id, card])), [corpus,state.queue,roundCards])
  const chineseById = useMemo(()=>new Map(chineseIndex.map(card=>[card.id,card])),[chineseIndex])
  const chapterCards = useMemo(() => corpus?.cards.filter(card => card.chapter === chapter) ?? [], [corpus, chapter])
  const sectionCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const card of chapterCards) counts.set(card.section, (counts.get(card.section) ?? 0) + 1)
    return [...counts].sort(([a], [b]) => sectionOrder.compare(a, b))
  }, [chapterCards])
  const available = useMemo(()=>chapterCards.filter(card => section === 'all' || card.section === section),[chapterCards,section])
  const frequencyReady = !frequency.loading && !frequency.error && !annotations.loading && !annotations.error && !accountImport.loading && !accountImport.error
  useEffect(() => {
    if (book === 'frequency' && !frequencyReady) return
    let active = true
    setReviewLoadedModule('')
    void (async () => {
      if (book === 'frequency') await migrateLegacyFrequencyProgress(owner, frequency.progress)
      const [rows, saved] = await Promise.all([listIELTSReviewProgress(owner, reviewModule), readIELTSReviewSession(owner, reviewModule)])
      if (!active) return
      setReviewProgress(rows)
      if (saved && typeof saved === 'object') {
        const state = saved as Record<string, unknown>
        if (!scopeTouched.current && !sourceParams.has('chapter') && typeof state.chapter === 'number' && chapters.includes(state.chapter)) setChapter(state.chapter)
        if (!scopeTouched.current && !sourceParams.has('section') && typeof state.section === 'string') setSection(state.section)
        if (state.mode === 'all' || state.mode === 'due' || state.mode === 'new') setReviewQueueMode(state.mode)
      }
      setReviewLoadedModule(reviewModule)
    })().catch(() => { if (active) { setQuestionSaveError('复习数据读取或旧词迁移失败，请稍后重试。'); setReviewLoadedModule('') } })
    return () => { active = false }
  }, [owner, reviewModule, book, frequencyReady, frequency.progress, sourceParams, chapters])
  useEffect(() => {
    if (reviewLoadedModule !== reviewModule) return
    void saveIELTSReviewSession(owner, reviewModule, { book, chapter, section, mode: reviewQueueMode })
      .catch(() => setQuestionSaveError('复习续学位置暂未保存，联网后会自动重试。'))
    void saveLearningResume(owner, `/ielts/listening?source=${book}&chapter=${chapter}&section=${encodeURIComponent(section)}`)
  }, [owner, reviewModule, reviewLoadedModule, book, chapter, section, reviewQueueMode])
  const reviewById = useMemo(() => new Map(reviewProgress.filter(row => row.module === reviewModule).map(row => [row.itemId, row])), [reviewProgress, reviewModule])
  const dueAvailable = useMemo(() => available.filter(card => { const row = reviewById.get(card.id); return !!row && row.fsrs.reps > 0 && row.fsrs.due.getTime() <= Date.now() }), [available, reviewById])
  const newAvailable = useMemo(() => available.filter(card => { const row = reviewById.get(card.id); return !row || row.fsrs.reps === 0 }), [available, reviewById])
  const reviewSummary = summarizeIELTSReviews(reviewProgress.filter(row => row.module === reviewModule), corpus?.cards.length ?? 0)
  const testCards = reviewQueueMode === 'due' ? dueAvailable : reviewQueueMode === 'new' ? newAvailable : [...dueAvailable, ...newAvailable]
  const chapterProgress = useMemo(() => summarizeFrequencyChapters(owner, corpus?.cards ?? [], frequency.progress), [owner, corpus, frequency.progress])
  const reviewingImport = book === 'frequency' && mode === 'walkman' && reviewImported && !!accountImport.model
  const reviewingAll = book === 'frequency' && mode === 'walkman' && reviewImported
  const current = byId.get(state.queue[state.results.length])
  const currentReviewRow = current ? reviewById.get(current.id) : undefined
  const ratingPreviews = current ? previewIELTSReview(currentReviewRow ?? {
    owner, module: reviewModule, itemId: current.id, fsrs: createInitialFSRSState(), lastRating: Rating.Good, updatedAt: 0,
  }) : null
  const importedDueCards = accountImport.model?.cards.filter(card => {
    const row = reviewById.get(card.id)
    return !!row && row.fsrs.reps > 0 && row.fsrs.due.getTime() <= Date.now()
  }) ?? []
  const currentAnnotation = current ? resolveFrequencyAnnotation(current.id, annotations.seeds, annotations.local,
    frequency.progress.find(record => record.cardId === current.id)?.reason) : undefined
  const currentFrequencyReason = questionReason === undefined
    ? currentAnnotation?.reason ?? null : questionReason
  const summary = summarizeResults(state.results)
  const active = state.queue.length > 0 && !state.finished
  const delayedFeedback = state.delayedFeedback === true
  const hasSetup = !active && !state.finished
  const mistakes = state.results.filter(result => !result.passed)
  const visibleResults = delayedFeedback ? state.results : mistakes
  const lastQuestion = state.results.length + 1 === state.queue.length
  const displayedSaveStatus = state.finished && !state.results.length
    ? 'empty'
    : state.finished && saveStatus === 'idle' ? 'saving' : saveStatus
  const historyPending = (book === 'frequency' || delayedFeedback) && state.finished && (displayedSaveStatus === 'saving' || displayedSaveStatus === 'failed')

  useEffect(() => { if (audioRef.current) audioRef.current.playbackRate = rate }, [rate])
  useEffect(() => {
    const session = sessionRef.current
    if (!state.finished || !session || !state.results.length) return
    let cancelled = false
    void saveIELTSHistory({ ...session, finishedAt: Date.now(), results: state.results }).then(() => {
      if (!cancelled) setSaveStatus('saved')
    }).catch(() => { if (!cancelled) setSaveStatus('failed') })
    return () => { cancelled = true }
  }, [state.finished, state.results, saveAttempt])

  function stopAudio() {
    trackerRef.current?.dispose()
    trackerRef.current = null
    if (audioRef.current) {
      audioRef.current.onended = null
      audioRef.current.onerror = null
      audioRef.current.pause()
      audioRef.current = null
    }
    setPlaying(false)
  }

  function play(card: IELTSCard) {
    if (questionSavingRef.current || !mountedRef.current) return
    stopAudio()
    setAudioError('')
    const audio = new Audio(card.audio)
    audio.playbackRate = rate
    audio.preservesPitch = true
    audioRef.current = audio
    trackerRef.current = new AudioTimeTracker(audio, { owner: getListeningOwner(), category: (card.sourceBook??book)==='frequency'?'frequency':'wanglu' })
    audio.onended = () => { if (audioRef.current === audio) setPlaying(false) }
    const failed = () => {
      if (audioRef.current !== audio) return
      setPlaying(false)
      setAudioError('音频未播放成功，请检查网络并点击重播。')
    }
    audio.onerror = failed
    setPlaying(true)
    void audio.play().catch(failed)
  }

  function start(cards: IELTSCard[], practice = false, assessment = false) {
    if (!cards.length || !corpus || authLoading || questionSavingRef.current ||
        (!assessment && (reviewLoadedModule !== reviewModule || (book === 'frequency' && !frequencyReady)))) return
    setQuestionReason(undefined)
    setQuestionSaveError('')
    setSessionSaveFailed(false)
    scopeTouched.current = true
    confirmedFrequencyIdsRef.current.clear()
    setRoundCards(new Map(cards.map(card=>[card.id,card])))
    sessionRef.current = createIELTSHistorySession({ owner, book, chapter, groupLabel:groupName(chapter), section, corpusVersion: corpus.version, total: cards.length, practice, delayedFeedback: assessment })
    setSaveStatus('idle')
    dispatch({ type: 'start', queue: cards.map(card => card.id), frequencyMode: book === 'frequency', delayedFeedback: assessment })
    play(cards[0])
  }

  function startAssessment() {
    const cards = [...available]
    for (let i = cards.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      const selected = cards[j]
      cards[j] = cards[i]
      cards[i] = selected
    }
    start(cards.slice(0, limit === 'all' ? cards.length : Number(limit)), false, true)
  }

  function recordAssessmentAnswer(answer: string) {
    if (!current || audioError || answerComposingRef.current) return
    dispatch({ type: 'record-delayed', result: { id: current.id, answer, passed: checkSpelling(answer, current.answers) } })
    const next = byId.get(state.queue[state.results.length + 1])
    if (next) play(next)
    else stopAudio()
  }

  async function confirm(rating: Rating) {
    if (!current || state.verdict === null || questionSavingRef.current) return
    if (book === 'frequency' && (state.verdict !== true || !state.firstAttempt)) return
    if (book === 'frequency' && confirmedFrequencyIdsRef.current.has(current.id)) return
    if (book === 'frequency' && (state.firstAttempt!.passed ? rating === Rating.Again : rating !== Rating.Again)) return
    const actualPassed = book === 'frequency' ? state.firstAttempt!.passed : state.verdict === true && rating !== Rating.Again
    questionSavingRef.current = true
    setQuestionSaving(true); setQuestionSaveError('')
    try {
      if (book === 'frequency') {
        const session = sessionRef.current
        if (!session) throw new Error('当前听写批次已失效，请重新开始。')
        if (questionReason !== undefined) await saveFrequencyAnnotation(owner, current.id, { reason: questionReason })
        await saveFrequencyOutcome({ owner, sessionId: session.id, cardId: current.id, passed: actualPassed, reason: currentFrequencyReason })
      }
      await recordIELTSReview(owner, reviewModule, current.id, rating)
      setReviewProgress(await listIELTSReviewProgress(owner, reviewModule))
    } catch (reason) {
      if (mountedRef.current) setQuestionSaveError(reason instanceof Error ? reason.message : '本题保存失败，答案和原因仍然保留。请重试保存后继续。')
      questionSavingRef.current = false
      if (mountedRef.current) setQuestionSaving(false)
      return
    }
    if (book === 'frequency') confirmedFrequencyIdsRef.current.add(current.id)
    questionSavingRef.current = false
    if (!mountedRef.current) return
    setQuestionSaving(false)
    if (book === 'frequency') setQuestionReason(undefined)
    dispatch({ type: 'confirm', id: current.id, passed: actualPassed })
    const next = byId.get(state.queue[state.results.length + 1])
    if (next) play(next)
    else stopAudio()
  }

  function retryQuestion() {
    if (book !== 'frequency' || state.verdict !== false || !current || questionSavingRef.current) return
    dispatch({ type: 'retry' })
    play(current)
  }

  function frequencyEnter() {
    if (questionSavingRef.current) return
    if (state.verdict === null) formRef.current?.requestSubmit()
    else if (state.verdict === false) retryQuestion()
    else void confirm(state.firstAttempt?.passed === false ? Rating.Again : Rating.Good)
  }

  // Capture Enter before native form/button activation so one press has one action.
  // The answer form remains the sole entry point for checking an input answer.
  useEffect(() => {
    if (book !== 'frequency' || !active || !current || delayedFeedback) return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null
      const button = target?.closest('button')
      const auxiliaryControl = !!button && !button.hasAttribute('data-frequency-enter')
      const contentEditable = target instanceof HTMLElement ? target.isContentEditable : !!target?.closest('[contenteditable="true"]')
      const answerInput = target === inputRef.current
      const shortcut = parseFrequencyShortcut({ key: event.key, ctrlKey: event.ctrlKey, altKey: event.altKey,
        metaKey: event.metaKey, shiftKey: event.shiftKey, repeat: event.repeat, isComposing: event.isComposing,
        keyCode: event.keyCode, targetTagName: target?.tagName, targetIsContentEditable: contentEditable,
        answerInput, targetIsAuxiliaryControl: auxiliaryControl })
      if (!shortcut) {
        // Held/modified/composing Enter must not fall through to a native
        // submit or button click. Notes retain their own newline behavior.
        const editable = contentEditable || ['TEXTAREA', 'SELECT'].includes(target?.tagName ?? '')
          || (target?.tagName === 'INPUT' && !answerInput)
        if (!editable && !auxiliaryControl && event.key === 'Enter') event.preventDefault()
        return
      }
      if (shortcut.type === 'reason') {
        if (state.firstAttempt?.passed !== false) return
        event.preventDefault()
        if (!questionSavingRef.current) setQuestionReason(shortcut.reason)
        return
      }
      event.preventDefault()
      if (!answerComposingRef.current) frequencyEnter()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  })

  useEffect(() => {
    if (active && state.verdict === null) inputRef.current?.focus()
  }, [active, state.results.length, state.verdict])

  function practicePath(queue: 'all' | 'due' | 'mistakes') {
    return `/word-practice?${new URLSearchParams({ source: book, chapter: String(chapter), section, queue, mode: 'dictation', limit })}`
  }

  function bookPath(value: typeof book) {
    const params = new URLSearchParams({ source: value, limit })
    if (mode === 'walkman' || mode === 'assessment') params.set('mode', mode)
    return `/ielts/listening?${params}`
  }

  function chooseScope(chapter: number, section: string) {
    scopeTouched.current = true
    setChapter(chapter)
    setSection(section)
    setReviewImported(false)
  }

  function leaveResults(nextMode = mode) {
    stopAudio()
    setMode(nextMode)
    sessionRef.current = null
    setRoundCards(new Map())
    dispatch({ type: 'start', queue: [] })
  }

  const speedField = <label className="block text-sm font-medium">播放速度
    <select className={selectField} value={rate} disabled={questionSaving} onChange={event => setRate(Number(event.target.value))}>
      {[0.5, 0.75, 1, 1.25, 1.5].map(value => <option key={value} value={value}>{value} 倍{value === 1 ? ' · 原速' : ''}</option>)}
    </select>
  </label>
  const assessmentCount = limit === 'all' ? available.length : Math.min(available.length, Number(limit))
  const startAction = mode === 'assessment'
    ? <Button className={setupButton} disabled={!assessmentCount} onClick={startAssessment}>开始集中检测 · {assessmentCount} 题</Button>
    : mode === 'dictation' && (available.length
      ? <Button asChild className={setupButton}><Link to={practicePath('all')}>进入即时纠错</Link></Button>
      : <Button className={setupButton} disabled>进入即时纠错</Button>)

  return (
    <div data-practice={active ? '' : undefined} className={`quiet-page space-y-5 ${hasSetup && startAction ? 'max-md:pb-24' : ''}`}>
      {hasSetup && <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link to="/ielts" className="inline-flex min-h-11 items-center text-sm text-[var(--app-accent)] underline-offset-4 hover:underline">返回雅思专区</Link>
          <h1 className="quiet-display text-3xl sm:text-4xl">雅思听力语料库</h1>
          <p className="mt-2 text-sm text-[var(--app-muted)]">先选练习方式，再选章节和小节。</p>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="选择语料库">
          {(['wanglu', 'frequency'] as const).map(value => <Button asChild key={value} className={setupButton} variant={book === value ? 'default' : 'outline'}>
            <Link reloadDocument to={bookPath(value)} aria-current={book === value ? 'page' : undefined}
              onClick={book === value ? event => event.preventDefault() : undefined}>{BOOK_TITLES[value]}</Link>
          </Button>)}
        </div>
      </header>}
      {hasSetup && <section aria-labelledby="ielts-mode-title" className="space-y-2">
        <h2 id="ielts-mode-title" className="font-semibold">选择练习方式</h2>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-[1.35fr_1.1fr_.8fr]">
          {([
            { value: 'dictation', title: '即时纠错', description: '逐词核对，答错后隐藏答案再拼。', icon: Pencil },
            { value: 'assessment', title: '集中检测', description: '乱序听写，交卷后统一查看答案。', icon: ClipboardList },
            { value: 'walkman', title: book === 'frequency' ? '随身听与到期复习' : '随身听', description: book === 'frequency' ? '播放高频词或复习到期词。' : '按小节连续播放中英双语。', icon: Headphones },
          ] as const).map(({ value, title, description, icon: Icon }) => <button key={value} type="button" aria-pressed={mode === value}
            onClick={() => { stopAudio(); setMode(value); if (value === 'walkman') setReviewImported(book === 'frequency') }}
            className={`min-w-0 rounded-xl border p-3 text-left md:p-4 ${value === 'walkman' ? 'col-span-2 md:col-span-1' : ''} ${mode === value ? 'border-[#245e53] bg-[#245e53] text-white' : 'border-[var(--app-line)] bg-[var(--app-surface)] hover:border-[#245e53]'}`}>
            <span className="flex items-center gap-2 font-semibold"><Icon aria-hidden="true" className="size-4 shrink-0" />{title}</span>
            <span className={`mt-1 block text-sm leading-5 ${mode === value ? 'text-[#edf7f4]' : 'text-[var(--app-muted)]'}`}>{description}</span>
          </button>)}
        </div>
      </section>}
      {!hasSetup && <div className="max-w-40">{speedField}</div>}
      {book === 'frequency' && frequency.loading && <p role="status">正在读取高频测试进度…</p>}
      {book === 'frequency' && frequency.error && <div role="alert">{frequency.error}<Button variant="outline" className="ml-3" onClick={frequency.retry}>重试读取进度</Button></div>}
      {book === 'frequency' && accountImport.loading && <p role="status">正在核对账号的个人测试记录…</p>}
      {book === 'frequency' && accountImport.error && <div role="alert">{accountImport.error}<Button variant="outline" className="ml-3" onClick={accountImport.retry}>重试个人记录</Button></div>}
      {book === 'frequency' && annotations.loading && <p role="status">正在读取高频笔记与标签…</p>}
      {book === 'frequency' && annotations.error && <div role="alert">{annotations.error}<Button variant="outline" className="ml-3" onClick={annotations.retry}>重新加载笔记</Button></div>}
      {loadError ? <div className={panel} role="alert">{loadError}<Button className="ml-3" onClick={() => setReload(reload + 1)}>重新加载</Button></div>
        : !corpus ? <div className={panel} role="status">正在加载听写语料…</div> : null}

      {corpus && hasSetup && <>
        <div className="grid min-w-0 items-start gap-3 md:grid-cols-[minmax(0,1.9fr)_minmax(15rem,1fr)]">
          <section className={setupPanel} aria-labelledby="ielts-scope-title">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 id="ielts-scope-title" className="text-xl font-semibold">{groupName(chapter)}</h2>
                <p className="mt-1 text-sm text-[var(--app-muted)]">共 {sectionCounts.length} 节 · {chapterCards.length} 词</p>
              </div>
              {!reviewingAll && <Button className={setupButton} variant={section === 'all' ? 'secondary' : 'outline'} aria-pressed={section === 'all'} onClick={() => chooseScope(chapter, 'all')}>全部小节</Button>}
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="选择章节">
              {book === 'frequency' && mode === 'walkman' && <Button className={setupButton} variant={reviewingAll ? 'default' : 'outline'} aria-pressed={reviewingAll}
                onClick={() => setReviewImported(true)}>{accountImport.model ? '我的导入 · 全部单元' : '全部单元'}</Button>}
              {chapters.map(ch => <Button className={setupButton} key={ch} variant={chapter === ch && !reviewingAll ? 'secondary' : 'outline'} aria-pressed={chapter === ch && !reviewingAll}
                onClick={() => chooseScope(ch, 'all')}>{groupName(ch)}{book === 'frequency' && <span className="text-xs tabular-nums">{frequencyReady ? chapterProgress.get(ch)?.mastered ?? 0 : '…'}/{chapterProgress.get(ch)?.total ?? 0}</span>}</Button>)}
            </div>
            {!reviewingAll && <div role="group" aria-label="选择小节" className="grid grid-cols-2 gap-2 min-[390px]:grid-cols-3">
              {sectionCounts.map(([value, count]) => <button key={value} type="button" aria-pressed={section === value}
                className={`grid min-h-14 min-w-0 gap-1 rounded-lg border px-2.5 py-2 text-left text-sm [overflow-wrap:anywhere] ${section === value ? 'border-[#245e53] bg-[#e3f0e9]' : 'border-[var(--app-line)] bg-[var(--app-surface)] hover:border-[#245e53]'}`}
                onClick={() => chooseScope(chapter, value)}><span className="font-semibold">{book === 'wanglu' && value.includes('.') ? `第 ${value.split('.').at(-1)} 节` : value}</span><span className="text-xs text-[var(--app-muted)]">{count} 词</span></button>)}
            </div>}
          </section>
          <section id="ielts-round-settings" className={`${setupPanel} scroll-mt-4`} aria-labelledby="ielts-settings-title">
            <div><h2 id="ielts-settings-title" className="text-xl font-semibold">本轮设置</h2>
              <p className="mt-1 text-sm text-[var(--app-muted)]">{reviewingAll ? '全部单元' : `${groupName(chapter)} · ${section === 'all' ? '全部小节' : section} · ${available.length} 词`}</p></div>
            {mode === 'assessment' && <p className="text-sm text-[var(--app-muted)]">从所选范围乱序出题，检测结果单独记入成绩日志。</p>}
            {(mode === 'dictation' || mode === 'assessment') && <label className="block text-sm font-medium">本轮题量
              <select className={selectField} value={limit} onChange={event => setLimit(event.target.value)}>
                <option value="10">10 题</option><option value="20">20 题</option><option value="50">50 题</option><option value="all">全部</option>
              </select>
            </label>}
            {mode !== 'dictation' && speedField}
            {startAction && <div className="hidden md:grid">{startAction}</div>}
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline" className={setupButton}><Link to={practicePath('mistakes')}>错词本</Link></Button>
              <Button asChild variant="outline" className={setupButton}><Link to={practicePath('due')}>到期复习</Link></Button>
              {book === 'frequency' && <Button variant={mode === 'notes' ? 'secondary' : 'ghost'} className={setupButton} aria-pressed={mode === 'notes'} onClick={() => { stopAudio(); setMode('notes') }}>词条笔记</Button>}
            </div>
            {mode === 'dictation' && <details className="border-t border-[var(--app-line)] pt-2">
              <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">逐题听写与队列</summary>
              {speedField}
              <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="间隔复习队列">
                {([['all', `到期优先 + 新词 · ${dueAvailable.length + newAvailable.length}`], ['due', `只复习到期 · ${dueAvailable.length}`], ['new', `只学新词 · ${newAvailable.length}`]] as const).map(([value, label]) => <Button key={value} className={setupButton} variant={reviewQueueMode === value ? 'secondary' : 'outline'} aria-pressed={reviewQueueMode === value} disabled={reviewLoadedModule !== reviewModule || (book === 'frequency' && !frequencyReady)} onClick={() => setReviewQueueMode(value)}>{label}</Button>)}
              </div>
              {reviewLoadedModule !== reviewModule && <p role="status" className="mt-2 text-xs text-[var(--app-muted)]">正在读取账号进度…</p>}
              <Button className={`mt-3 ${setupButton}`} variant="outline" disabled={!testCards.length || reviewLoadedModule !== reviewModule || (book === 'frequency' && !frequencyReady)} onClick={() => start(limit === 'all' ? testCards : testCards.slice(0, Number(limit)))}>开始逐题听写</Button>
              {book === 'frequency' && <Button className={`mt-2 ${setupButton}`} variant="ghost" disabled={!available.length || !frequencyReady || reviewLoadedModule !== reviewModule} onClick={() => start(limit === 'all' ? available : available.slice(0, Number(limit)))}>重新测验所选内容</Button>}
            </details>}
          </section>
        </div>
        {startAction && <div className="fixed inset-x-2 bottom-[calc(5rem+env(safe-area-inset-bottom,0px))] z-40 flex items-center justify-between gap-2 rounded-xl border border-[var(--app-line)] bg-[var(--app-surface)] p-2 shadow-sm md:hidden">
          <a href="#ielts-round-settings" className="inline-flex min-h-11 min-w-0 items-center px-1 text-sm font-medium text-[var(--app-accent)] underline">本轮设置</a>{startAction}
        </div>}
        {mode === 'notes' && book === 'frequency' && frequencyReady && <IELTSNotesLibrary key={`${owner}:${chapter}:${section}`} owner={owner} cards={available}
          seeds={annotations.seeds} local={annotations.local} progress={frequency.progress} />}
        {mode === 'walkman' && (book === 'frequency' ? frequencyReady && (reviewingImport && accountImport.model ? <IELTSFrequencyReview key={`${owner}:import`} owner={owner} cards={accountImport.model.cards} progress={frequency.progress} reviewRows={reviewProgress} chineseById={personalChinese} rate={rate}
            indexError="" onReload={accountImport.retry} onStart={cards => start(cards, true)} showFocusLink={false} seeds={annotations.seeds} local={annotations.local} /> : <IELTSFrequencyReview key={`${owner}:${reviewingAll ? 'all' : `${chapter}:${section}`}`} owner={owner} cards={reviewingAll ? corpus.cards : available} progress={frequency.progress} reviewRows={reviewProgress}
            seeds={annotations.seeds} local={annotations.local} chapter={reviewingAll ? undefined : chapter} section={reviewingAll ? 'all' : section} showFocusLink={!reviewingAll}
            chineseById={chineseById} rate={rate} indexError={indexError} onReload={() => setReload(value => value + 1)} onStart={cards => start(cards, true)} />)
          : <IELTSWalkman corpus={corpus} chapter={chapter} section={section} title={bookTitle} rate={rate} book={book} />)}
        <div className="flex flex-wrap items-center gap-2">
          {book !== 'frequency' || reviewLoadedModule === reviewModule ? <p role="status" className="text-sm text-[var(--app-muted)]">{BOOK_TITLES[book]} · 已学 {reviewSummary.learned} / {corpus.cards.length} 词 · 到期 {reviewSummary.due} 词 · 新词 {reviewSummary.fresh} 词</p> : <p role="status" className="text-sm text-[var(--app-muted)]">正在同步学习进度…</p>}
          <StudioDiscussionLink lesson="/ielts/listening" />
        </div>
      </>}

      {book === 'frequency' && mode === 'dictation' && corpus && !active && !state.finished && <details className={panel}>
        <summary className="min-h-11 cursor-pointer font-semibold">我的测试记录与导入</summary>
        {accountImport.model && frequencyReady ? <>
          <p className="mt-3 text-sm">已导入 {accountImport.model.seed.total} 个词 · 原正确词按“良好”建立排程 · 原错词按“重来”进入复习</p>
          <p className="mt-2 text-sm text-[var(--app-muted)]">重复词只保留一次；手机和电脑登录同一账号后可同步评分与续学位置。</p>
          <Button className="mt-4" variant="outline" disabled={!reviewLoadedModule || !importedDueCards.length} onClick={() => start(importedDueCards, true)}>复习导入到期词 · {importedDueCards.length} 词</Button>
        </> : !accountImport.loading && !accountImport.error && <p className="mt-3 text-sm text-[var(--app-muted)]">可导入已有测试结果，已掌握的词会自动跳过。</p>}
        <FrequencyTestImport owner={owner} cards={corpus.cards} onImported={() => { accountImport.retry(); frequency.retry() }} />
      </details>}


      {active && current && <section className={panel} aria-label="听写题目">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--app-line)] pb-4 text-sm text-[var(--app-muted)]">
          <span>{delayedFeedback && '集中检测 · '}{groupName(current.chapter)} · {current.section} · 第 {state.results.length + 1} / {state.queue.length} 题</span>
          <Button variant="ghost" size="sm" disabled={questionSaving || (!delayedFeedback && !!questionSaveError)} onClick={() => {
            if (questionSavingRef.current || (!delayedFeedback && questionSaveError)) return
            if (delayedFeedback && !window.confirm('还有 ' + (state.queue.length - state.results.length) + ' 题未提交。未提交的题目不计入成绩，确定提前交卷？')) return
            stopAudio()
            dispatch({ type: 'finish' })
          }}>{delayedFeedback ? '提前交卷' : '结束本轮'}</Button>
        </div>
        {sessionSaveFailed && <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 text-sm text-red-700">
          刷新后的续练位置暂未保存。<Button type="button" variant="outline" size="sm" onClick={() => setSessionSaveAttempt(attempt => attempt + 1)}>重试保存进度</Button>
        </div>}
        <div className="my-5 text-center">
          <Button size="lg" variant="outline" disabled={questionSaving} onClick={() => play(current)}><Volume2 className="mr-2 h-5 w-5" />{playing ? '正在播放 · 点击重播' : '重播发音'}</Button>
          {audioError && <p role="alert" className="mt-3 text-sm text-red-600">{audioError}</p>}
          <p className="mt-4 text-sm text-[var(--app-muted)]">听到什么，就写下什么。</p>
          {delayedFeedback ? <p className="mt-2 text-sm text-[var(--app-muted)]">交卷后统一查看答案和成绩。跳过的题按错误计。</p>
            : book === 'frequency' && <p className="mt-2 text-sm text-[var(--app-muted)]">Enter 检查答案 · 答错后 Enter 隐藏答案重拼 · 答对后 Enter 保存并进入下一词</p>}
        </div>
        <form ref={formRef} onSubmit={event => {
          event.preventDefault()
          if (state.verdict !== null || !state.draft.trim() || audioError || questionSavingRef.current || answerComposingRef.current) return
          if (delayedFeedback) {
            recordAssessmentAnswer(state.draft)
            return
          }
          stopAudio()
          dispatch({ type: 'check', answer: state.draft, correct: checkSpelling(state.draft, current.answers) })
        }}>
          <label htmlFor="ielts-answer" className="text-sm">你的答案</label>
          <input ref={inputRef} id="ielts-answer" value={state.draft} disabled={state.verdict !== null}
            onCompositionStart={() => { answerComposingRef.current = true }} onCompositionEnd={() => { answerComposingRef.current = false }}
            onChange={event => dispatch({ type: 'input', value: event.target.value })}
            autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false}
            placeholder="输入英文单词或词组" className="mt-2 w-full rounded-[var(--app-radius)] border border-[var(--app-line)] bg-[var(--app-surface)] p-4 text-xl transition-colors focus:border-[var(--app-accent)] disabled:opacity-75" />
          {state.verdict === null && <div className="mt-5 flex flex-wrap gap-3">
            <Button data-frequency-enter type="submit" disabled={!state.draft.trim() || !!audioError}>
              {delayedFeedback ? lastQuestion ? '交卷并查看答案' : '提交并下一题' : '检查答案'}
            </Button>
            <Button type="button" variant="outline" disabled={!!audioError} onClick={() => {
              if (delayedFeedback) {
                recordAssessmentAnswer('')
                return
              }
              stopAudio(); dispatch({ type: 'check', answer: state.draft, correct: false })
            }}>{delayedFeedback ? lastQuestion ? '跳过并交卷' : '跳过这题' : '不会，查看答案'}</Button>
          </div>}
        </form>
        {!delayedFeedback && state.verdict !== null && <div className="mt-6 border-t border-[var(--app-line)] pt-6" aria-live="polite">
          <p className={`flex items-center gap-2 font-semibold ${state.verdict ? 'text-emerald-700' : 'text-red-600'}`}>
            {state.verdict ? <Check className="h-5 w-5" /> : <X className="h-5 w-5" />}系统判定：{state.verdict ? '通过' : '不通过'}
          </p>
          <p className="mt-4 text-sm text-[var(--app-muted)]">参考答案</p><p className="mt-1 break-words text-2xl font-semibold">{current.word}</p>
          {current.chinese && <p className="mt-2 text-[var(--app-muted)]">{current.chinese}</p>}
          {current.answers.length > 1 && <p className="mt-2 text-sm text-[var(--app-muted)]">可接受：{current.answers.join(' / ')}</p>}
          {book === 'frequency' ? <>
            {currentAnnotation && <div className="mt-5"><IELTSWordNotes key={`${owner}:${current.id}`} owner={owner} card={current}
              annotation={currentAnnotation} showReason={false} disabled={questionSaving} /></div>}
            {state.firstAttempt?.passed === false && <div className="mt-5 text-sm" role="group" aria-label="本题错题原因">
              <p>错题原因（可选）</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {(['pronunciation', 'spelling', 'both'] as const).map((reason, index) => <Button data-frequency-enter key={reason} type="button"
                  disabled={questionSaving} variant={currentFrequencyReason === reason ? 'default' : 'outline'} aria-pressed={currentFrequencyReason === reason}
                  onClick={() => { if (!questionSavingRef.current) setQuestionReason(reason) }}
                  onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.preventDefault() }}>
                  Ctrl+{index + 1} {FREQUENCY_REASON_LABELS[reason]}
                </Button>)}
                <Button data-frequency-enter type="button" variant="ghost" disabled={questionSaving} onClick={() => { if (!questionSavingRef.current) setQuestionReason(null) }}
                  onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.preventDefault() }}>清除标签</Button>
              </div><p className="mt-2 text-[var(--app-muted)]">鼠标点击或 Ctrl+1 / 2 / 3 标注；Enter 只检查、重拼或进入下一词。标签不影响判定。</p>
            </div>}
            <p className="mt-5 text-sm text-[var(--app-muted)]">{state.firstAttempt?.passed === false ? '首次答错仍计为错题；重拼不增加测试次数，按“重来”重新排程。' : '首次答对计入通过，可选择困难、良好或简单。'}{state.verdict ? ' Enter 默认按良好保存并进入下一词。' : ' Enter 隐藏答案，在本词重新拼写。'}</p>
            {questionSaveError && <p role="alert" className="mt-3 text-sm text-red-600">{questionSaveError}</p>}
            <Button data-frequency-enter className="mt-4" disabled={questionSaving} onClick={frequencyEnter}>{questionSaving ? '正在保存本题…' : questionSaveError ? '重试保存本题' : state.verdict ? '保存并进入下一词 · Enter' : '隐藏答案，重新拼写 · Enter'}</Button>
            {state.verdict === true && state.firstAttempt && <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="记忆程度评分">
              {(state.firstAttempt.passed ? REVIEW_RATINGS.slice(1) : [REVIEW_RATINGS[0]]).map(({ rating, label }) => <Button data-frequency-enter key={rating} type="button" variant="outline" disabled={questionSaving || questionSaveError !== ''} onClick={() => void confirm(rating)} className="min-h-14 flex-col gap-0.5">
                <span>{label}</span><small className="text-xs text-[var(--app-muted)]">{ratingPreviews ? `${formatIELTSInterval(ratingPreviews[rating].due)}后` : ''}</small>
              </Button>)}
            </div>}
          </> : <>
            <p className="mt-5 text-sm text-[var(--app-muted)]">按你实际记忆程度选择，系统会计算下一次复习间隔并保存到账号。</p>
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {(state.verdict ? REVIEW_RATINGS.slice(1) : [REVIEW_RATINGS[0]]).map(({ rating, label }) => <Button key={rating} variant="outline" disabled={questionSaving || questionSaveError !== ''} onClick={() => { void confirm(rating) }} className="min-h-14 flex-col gap-0.5">
                <span>{label}</span><small className="text-xs text-[var(--app-muted)]">{ratingPreviews ? `${formatIELTSInterval(ratingPreviews[rating].due)}后` : ''}</small>
              </Button>)}
            </div>
          </>}
        </div>}
        <p className="mt-6 text-sm text-[var(--app-muted)]">{delayedFeedback ? `已提交 ${summary.answered} 题` : `已确认 ${summary.answered} 题 · 通过 ${summary.passed} 题 · 当前准确率 ${summary.accuracy === null ? '—' : `${summary.accuracy}%`}`}</p>
      </section>}

      {state.finished && <section className={panel} aria-label="听写结果">
        <p className="quiet-kicker">{delayedFeedback ? '集中检测结果' : '本轮听写结果'}</p>
        <h2 className="quiet-display mt-4 text-6xl">{summary.accuracy === null ? '—' : `${summary.accuracy}%`}</h2>
        <p className="mt-4 text-[var(--app-muted)]">通过 {summary.passed} 题 · 不通过 {summary.failed} 题 · 已确认 {summary.answered} / {state.queue.length} 题</p>
        <p className="mt-2 text-sm text-[var(--app-muted)]">准确率 = 通过题数 ÷ 已确认题数。未确认的题目不计入。</p>
        <p role="status" className="mt-2 text-sm text-[var(--app-muted)]">{displayedSaveStatus === 'saved' ? '成绩已保存到本机日志，刷新后仍可查看。' : displayedSaveStatus === 'empty' ? '本轮没有确认题目，不保存成绩。' : displayedSaveStatus === 'failed' ? '成绩保存失败，本轮结果仍可查看。' : '正在保存成绩…'}</p>
        {displayedSaveStatus === 'failed' && <Button className="mt-3" variant="outline" onClick={() => { setSaveStatus('idle'); setSaveAttempt(value => value + 1) }}>重试保存日志</Button>}
        <div className="my-6 flex flex-wrap gap-3">
          <Button variant="outline" disabled={historyPending} onClick={() => leaveResults()}>选择新一轮</Button>
          <Button disabled={!mistakes.length || authLoading || displayedSaveStatus === 'saving' || displayedSaveStatus === 'failed' || reviewLoadedModule !== reviewModule || (book === 'frequency' && !frequencyReady)} onClick={() => {
            setMode('dictation')
            start(mistakes.map(result => byId.get(result.id)).filter((card): card is IELTSCard => !!card), true)
          }}>
            <RotateCcw className="mr-2 h-4 w-4" />重练错题 · {mistakes.length} 题
          </Button>
          {book === 'frequency' && <Button variant="outline" disabled={historyPending} onClick={() => leaveResults('walkman')}>查看待复习错词</Button>}
        </div>
        {!!visibleResults.length && <div className="space-y-3 border-t border-[var(--app-line)] pt-5">
          <h3 className="font-semibold">{delayedFeedback ? '参考答案' : '本轮错题'}</h3>
          {visibleResults.map(result => {
            const card = byId.get(result.id)
            return card ? <div key={result.id} className="flex items-center justify-between gap-3 border-b border-[var(--app-line)] pb-3">
              <div className="min-w-0">
                <p className="break-words font-medium">{card.word}{delayedFeedback && <span className="ml-2 text-sm text-[var(--app-muted)]">{result.passed ? '正确' : '错误'}</span>}</p>
                <p className="break-words text-sm text-[var(--app-muted)]">你的答案：{result.answer || '不会 / 未填写'} · {card.section}</p>
              </div>
              <Button variant="ghost" size="icon" aria-label={`播放 ${card.word}`} onClick={() => play(card)}><Volume2 className="h-4 w-4" /></Button>
            </div> : null
          })}
          {audioError && <p role="alert" className="text-sm text-red-600">{audioError}</p>}
        </div>}
      </section>}
      {!active && (mode === 'dictation' || mode === 'assessment') && !authLoading && <IELTSHistory key={owner} owner={owner} />}
    </div>
  )
}
