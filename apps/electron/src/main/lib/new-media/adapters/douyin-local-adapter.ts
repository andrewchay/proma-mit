import type { PlatformAdapter } from '../platform-adapter'
import { LOCAL_ONLY_CAPABILITIES, PlatformAdapterError } from '../platform-adapter'

export const douyinLocalAdapter: PlatformAdapter = {
  platform: 'douyin',
  displayName: '抖音',
  authorization: {
    method: 'unavailable',
    available: false,
    description: '抖音账号在本地登记，登录和发布请使用抖音创作者中心。',
    requestedScopes: [],
  },
  getCapabilities: () => ({ ...LOCAL_ONLY_CAPABILITIES }),
  async beginAuthorization() {
    throw new PlatformAdapterError('authorization_unavailable', this.authorization.description)
  },
  async validateAuthorization() {
    throw new PlatformAdapterError('authorization_unavailable', this.authorization.description)
  },
}
