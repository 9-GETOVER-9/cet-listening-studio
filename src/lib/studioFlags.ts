import { createContext, useContext } from 'react'

export type StudioFlag = 'community' | 'messages' | 'market' | 'cash'
export type StudioFlags = Partial<Record<StudioFlag, boolean>>

export const StudioFlagsContext = createContext<StudioFlags>({})
export function useStudioFlag(key: StudioFlag) { return useContext(StudioFlagsContext)[key] === true }
