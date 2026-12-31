import { useAtom, useAtomValue } from 'jotai'
import { ArrowLeft } from 'lucide-react'
import { activeViewAtom, moduleBackAtom } from '@/atoms/active-view'

export function ModuleBackButton({ onBack }: { onBack?: () => void }) {
  const [label, back] = useAtom(moduleBackAtom)
  // 内嵌模块由项目页头负责关闭，保留原项目和选中页。
  if (useAtomValue(activeViewAtom) === 'project-studio') return null
  return (
    <button type="button" onClick={onBack ?? back} className="gv-button gv-link titlebar-no-drag">
      <ArrowLeft size={15} />
      {label}
    </button>
  )
}
