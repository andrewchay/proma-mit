import { atom } from 'jotai'

/** 指向外发审批的权威记录，进入模块后消费。 */
export const newMediaApprovalNavigationAtom = atom<{ actionId: string } | null>(null)
