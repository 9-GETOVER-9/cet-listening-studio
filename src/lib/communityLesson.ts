type LessonKind = 'card' | 'shadowing' | 'ielts_reading' | 'ielts_listening'

const labels: Record<LessonKind, string> = {
  card: '关联精听练习',
  shadowing: '关联新概念跟读',
  ielts_reading: '关联雅思阅读训练',
  ielts_listening: '关联雅思听力训练',
}

const identifier = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/
const position = /^[0-9]{1,6}$/
const cardOptions = { index: position, targetCardId: identifier }
const shadowingOptions = { start: position, end: position, mode: /^(visible|hidden)$/, targetId: identifier }

// Keep the approved route and parameter grammar in sync with community_lesson_kind in the migration.
export function communityLessonLink(path: string | null): { path: string; kind: LessonKind; label: string } | null {
  if (!path || path.length > 350 || /[^A-Za-z0-9_./?=&-]/.test(path)) return null
  if (path === '/ielts/reading-538') return { path, kind: 'ielts_reading', label: labels.ielts_reading }
  if (path === '/ielts/listening') return { path, kind: 'ielts_listening', label: labels.ielts_listening }
  const match = /^\/(card|nce\/shadowing)\/([A-Za-z0-9][A-Za-z0-9_.-]{0,127})(?:\?([^?]+))?$/.exec(path)
  if (!match) return null
  const kind = match[1] === 'card' ? 'card' : 'shadowing'
  const options: Record<string, RegExp> = kind === 'card' ? cardOptions : shadowingOptions
  const seen = new Set<string>()
  for (const pair of match[3]?.split('&') ?? []) {
    const [name, value, ...extra] = pair.split('=')
    if (!Object.hasOwn(options, name) || !value || extra.length || seen.has(name) || !options[name].test(value)) return null
    seen.add(name)
  }
  return { path, kind, label: labels[kind] }
}
