import { useEffect, useState, type ReactNode } from 'react'
import { StudioFlagsContext, type StudioFlags } from '@/lib/studioFlags'
import { supabase } from '@/lib/supabase'

export function StudioFlagsProvider({ children }: { children: ReactNode }) {
  const [flags, setFlags] = useState<StudioFlags>({})
  useEffect(() => {
    const abort = new AbortController()
    async function load() {
      try {
        const { data, error } = await supabase.from('studio_flags').select('key,enabled').abortSignal(abort.signal)
        if (!abort.signal.aborted) setFlags(!error && data ? Object.fromEntries(data.map(row => [row.key, row.enabled])) : {})
      } catch {
        if (!abort.signal.aborted) setFlags({})
      }
    }
    function refresh() { if (document.visibilityState === 'visible') void load() }
    void load()
    document.addEventListener('visibilitychange', refresh)
    return () => { abort.abort(); document.removeEventListener('visibilitychange', refresh) }
  }, [])
  return <StudioFlagsContext.Provider value={flags}>{children}</StudioFlagsContext.Provider>
}
