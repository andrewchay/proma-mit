import { FolderPlus, Paperclip } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export function AttachmentMenu({ onAttachFile, onAttachFolder, disabled }: { onAttachFile: () => void; onAttachFolder?: () => void; disabled?: boolean }) {
  const caption = onAttachFolder ? '添加文件或文件夹' : '添加文件'
  const button = <Button type="button" variant="ghost" size="icon" disabled={disabled} className="size-[36px] shrink-0 rounded-full text-foreground/60 hover:text-foreground"
    aria-label={caption} onClick={onAttachFolder ? undefined : onAttachFile}><Paperclip className="size-5" /></Button>
  if (!onAttachFolder) return button
  return <Popover>
    <Tooltip>
      <TooltipTrigger asChild><PopoverTrigger asChild>{button}</PopoverTrigger></TooltipTrigger>
      <TooltipContent side="top"><p>{caption}</p></TooltipContent>
    </Tooltip>
    <PopoverContent side="top" align="start" className="w-52 p-1.5" onOpenAutoFocus={event => event.preventDefault()}>
      <button type="button" onClick={onAttachFile} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-sm hover:bg-accent"><Paperclip className="size-4 text-muted-foreground" /> 添加文件</button>
      <button type="button" onClick={onAttachFolder} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-sm hover:bg-accent"><FolderPlus className="size-4 text-muted-foreground" /> 附加文件夹</button>
    </PopoverContent>
  </Popover>
}
