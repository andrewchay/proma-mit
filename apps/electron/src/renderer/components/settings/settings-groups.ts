import { Bell, Blocks, CreditCard, Gauge, HardDrive, Info, Palette, ShieldCheck, User, type LucideIcon } from 'lucide-react'
import type { SettingsGroup } from '@/atoms/settings-directory'

export const groupIcons = {
  个人与账户: User, 通用与外观: Palette, 通知与提醒: Bell, 模型与费用: CreditCard,
  安全与权限: ShieldCheck, 数据与存储: HardDrive, 高级与关于: Info,
  应用与能力: Blocks, 系统健康: Gauge,
} satisfies Record<SettingsGroup, LucideIcon>
