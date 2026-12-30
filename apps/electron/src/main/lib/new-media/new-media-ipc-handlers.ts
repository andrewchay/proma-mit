/**
 * 新媒体运营 IPC 处理器注册。
 *
 * 独立成模块的原因：仅依赖 new-media 领域服务与 electron，便于在被测与打包场景
 * 单独注册和校验，不会把营销、项目管理等无关重模块拉进依赖闭包。
 * 所有入参先经 new-media-ipc-validation 校验，再进入服务层。
 */

import { requireMainFrame } from '../main-frame'
import type { IpcMainInvokeEvent, OpenDialogOptions, WebContents } from 'electron'
import { BrowserWindow, dialog, ipcMain } from 'electron'
import { NEW_MEDIA_IPC_CHANNELS } from '@gravitas/shared'
import { copyFile, readFile, stat, writeFile } from 'node:fs/promises'
import { mainFrameHandler } from '../main-frame-ipc'
import { withNewMediaIpcValidation } from './new-media-ipc-validation'

export function registerNewMediaIpcHandlers(): void {
  // 注册已知的真实执行器（幂等：重复注册会被 registry 拒绝，这里先做存在性判断）。
  void (async () => {
    try {
      const { listControlledActionExecutors, getControlledActionExecutor } = await import('./new-media-controlled-executor')
      if (!getControlledActionExecutor('publish', 'wechat-official-account')) {
        const { registerWechatPublishExecutor } = await import('./adapters/wechat-direct-publish-service')
        registerWechatPublishExecutor()
      }
      void listControlledActionExecutors
    } catch (error) {
      // 注册失败不能影响其它通道；执行时会因缺少执行器而明确报错。
      console.error('[新媒体] 真实执行器注册失败', error)
    }
  })()

  // 所有入参先经 new-media-ipc-validation 校验，再进入服务层。
  const register = mainFrameHandler(ipcMain)
  const nmValidation = () => import('./new-media-ipc-validation')
  /**
   * 统一包装：校验错误以 `new_media:<code>:<field>` 形式抛出，
   * 渲染进程可按稳定错误码分支，无需解析自由文本。
   */
  const handle = (channel: string, listener: (event: IpcMainInvokeEvent, ...args: never[]) => Promise<unknown>): void => {
    register(channel, (event, ...args) =>
      withNewMediaIpcValidation(() => listener(event, ...(args as never[]))))
  }

  const editorialReference = async (input: Record<string, unknown>) => {
    const v = await nmValidation()
    return {
      topicId: v.requireId(input.topicId, '选题'),
      platform: v.requirePlatform(input.platform),
      fingerprint: v.requireId(input.fingerprint, '成稿版本'),
    }
  }
  handle(NEW_MEDIA_IPC_CHANNELS.CREATE_EDITORIAL_TOPIC, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const topic = v.assertPlainObject(input, '选题')
    return (await import('./editorial-topics')).createEditorialTopic({
      title: v.requireRichText(topic.title, '选题', 200), brief: v.requireRichText(topic.brief, '创作简报', 10000),
      autoProduce: topic.autoProduce === true,
    })
  })
  handle(NEW_MEDIA_IPC_CHANNELS.CREATE_EDITORIAL_VIDEO_SAMPLE, async () =>
    (await import('./editorial-media')).createEditorialVideoSample())
  handle(NEW_MEDIA_IPC_CHANNELS.LIST_EDITORIAL_TOPICS, async () => (await import('./editorial-topics')).listEditorialTopics())
  handle(NEW_MEDIA_IPC_CHANNELS.GET_EDITORIAL_TOPIC, async (_: unknown, topicId: unknown) => {
    const { requireId } = await nmValidation()
    return (await import('./editorial-topics')).getEditorialTopicView(requireId(topicId, '选题'))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.START_EDITORIAL_PRODUCTION, async (_: unknown, topicId: unknown) => {
    const { requireId } = await nmValidation()
    return (await import('./editorial-production')).startEditorialProduction(requireId(topicId, '选题'), 'user')
  })
  handle(NEW_MEDIA_IPC_CHANNELS.REVIEW_EDITORIAL_COPY, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const review = v.assertPlainObject(input, '审稿')
    return (await import('./editorial-topics')).reviewEditorialCopy({
      ...await editorialReference(review),
      verdict: v.requireEnum(review.verdict, ['approved', 'changes-requested'] as const, '审稿结论'),
      note: review.note === undefined ? undefined : v.requireRichText(review.note, '修改意见', 3000),
    })
  })
  handle(NEW_MEDIA_IPC_CHANNELS.GENERATE_EDITORIAL_IMAGE, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const image = v.assertPlainObject(input, '生图')
    const index = image.illustrationIndex === undefined ? undefined : v.requireFiniteNumber(image.illustrationIndex, '配图序号', { min: 1, max: 6 })
    if (index !== undefined && !Number.isInteger(index)) throw new Error('配图序号须为整数')
    await (await import('./editorial-media')).generateEditorialImage({
      ...await editorialReference(image),
      prompt: v.requireRichText(image.prompt, '画面描述', 3000),
      slot: v.requireEnum(image.slot, ['cover', 'illustration'] as const, '图片用途'),
      illustrationIndex: index,
    })
  })
  handle(NEW_MEDIA_IPC_CHANNELS.LIST_EDITORIAL_VIDEO_OPTIONS, async () =>
    (await import('../marketing/video/video-catalog-service')).listEditorialVideoOptions())
  handle(NEW_MEDIA_IPC_CHANNELS.LIST_EDITORIAL_VIDEO_TASKS, async (_: unknown, topic: unknown) => {
    const { requireId } = await nmValidation()
    return (await import('./editorial-video-tasks')).listEditorialVideoTasks(requireId(topic, '选题'))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.QUERY_EDITORIAL_VIDEO_TASK, async (_: unknown, topic: unknown, task: unknown) => {
    const { requireId } = await nmValidation()
    return (await import('./editorial-video-tasks')).queryEditorialVideoTask(requireId(topic, '选题'), requireId(task, '原任务记录'))
  })
  const seedanceBudgetChannel = async (raw: unknown) => {
    const v = await nmValidation()
    const value = v.assertPlainObject(raw, 'Seedance 渠道')
    const { resolveSelectedVideoEngine } = await import('../marketing/video/video-credential-resolver')
    return resolveSelectedVideoEngine({
      engine: 'seedance',
      channelId: v.requireId(value.channelId, '视频渠道'),
      channelUpdatedAt: v.requireFiniteNumber(value.channelUpdatedAt, '视频渠道版本', { min: 1 }),
      model: v.requireRichText(value.model, '视频模型', 256),
    })
  }
  const seedanceBudgetMode = async (mode: unknown) =>
    (await nmValidation()).requireEnum(mode ?? 'text', ['text', 'first-frame'] as const, '视频输入类型')
  handle(NEW_MEDIA_IPC_CHANNELS.GET_EDITORIAL_SEEDANCE_BUDGET, async (_: unknown, selection: unknown, mode: unknown) => {
    const channel = await seedanceBudgetChannel(selection)
    return (await import('./editorial-seedance-budget')).getSeedanceBudgetStatus(channel, await seedanceBudgetMode(mode))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.SAVE_EDITORIAL_SEEDANCE_BUDGET, async (_: unknown, selection: unknown, raw: unknown, mode: unknown) => {
    const v = await nmValidation()
    const input = v.assertPlainObject(raw, 'Seedance 费用配置')
    const { saveSeedanceBudgetPolicy } = await import('./editorial-seedance-budget')
    const policy = {
      perShotFen: v.requireFiniteNumber(input.perShotFen, '每镜头预留分', { min: 1, max: Number.MAX_SAFE_INTEGER }),
      operationLimitFen: v.requireFiniteNumber(input.operationLimitFen, '单作业上限分', { min: 1, max: Number.MAX_SAFE_INTEGER }),
    }
    return saveSeedanceBudgetPolicy(await seedanceBudgetChannel(selection), policy, await seedanceBudgetMode(mode))
  })
  const seedanceApprovals = new Map<string, AbortController>()
  const seedanceApprovalKey = (sender: WebContents, reference: { topicId: string, fingerprint: string }) =>
    JSON.stringify([sender.id, reference.topicId, reference.fingerprint])
  handle(NEW_MEDIA_IPC_CHANNELS.REVOKE_EDITORIAL_SEEDANCE, async (event, input: unknown) => {
    const v = await nmValidation()
    const reference = await editorialReference(v.assertPlainObject(input, 'Seedance 授权'))
    if (reference.platform !== 'douyin') return
    seedanceApprovals.get(seedanceApprovalKey(event.sender, reference))?.abort()
  })
  handle(NEW_MEDIA_IPC_CHANNELS.GENERATE_EDITORIAL_VIDEO, async (event, input: unknown, engine: unknown, shot: unknown, withFirstFrame: unknown) => {
    const v = await nmValidation()
    const reference = await editorialReference(v.assertPlainObject(input, '成片'))
    if (withFirstFrame !== undefined && typeof withFirstFrame !== 'boolean') throw new Error('首帧选项无效')
    let revision: import('@gravitas/shared').EditorialVideoShotRevision | undefined
    if (shot !== undefined) {
      const part = v.assertPlainObject(shot, '单镜头重做')
      const index = v.requireFiniteNumber(part.index, '镜头序号', { min: 0, max: 2 })
      if (!Number.isInteger(index)) throw new Error('镜头序号须为整数')
      revision = {
        index,
        visual: part.visual === undefined ? undefined : v.requireRichText(part.visual, '新画面', 1500),
        subtitle: part.subtitle === undefined ? undefined : v.requireRichText(part.subtitle, '新字幕', 60),
      }
    }
    const engines = ['seedance', 'minimax-h3'] as const
    const selection = typeof engine === 'string' ? v.requireEnum(engine, engines, '视频渠道') : (() => {
      const input = v.assertPlainObject(engine, '视频选项')
      const channelId = input.channelId === undefined ? undefined : v.requireId(input.channelId, '视频渠道')
      return {
        engine: v.requireEnum(input.engine, engines, '视频引擎'),
        model: v.requireRichText(input.model, '视频模型', 256),
        channelId,
        channelUpdatedAt: channelId ? v.requireFiniteNumber(input.channelUpdatedAt, '视频渠道版本', { min: 0 }) : undefined,
      }
    })()
    if (typeof selection === 'string' || selection.engine !== 'seedance' || !selection.channelId) {
      if (withFirstFrame) throw new Error('首帧图生需要已配置的火山方舟渠道')
      await (await import('./editorial-media')).generateEditorialVideo(reference, selection, revision)
      return
    }
    const key = seedanceApprovalKey(event.sender, reference)
    if (seedanceApprovals.has(key)) throw new Error('此稿件正在生成 Seedance 素材')
    const grant = new AbortController()
    seedanceApprovals.set(key, grant)
    const revoke = () => grant.abort()
    event.sender.once('destroyed', revoke)
    try {
      const { generateEditorialVideo } = await import('./editorial-media')
      let firstFrame: Parameters<typeof generateEditorialVideo>[4]
      let firstFrameName: string | undefined
      if (withFirstFrame) {
        const { listEditorialVideoOptions } = await import('../marketing/video/video-catalog-service')
        if (!listEditorialVideoOptions().some(option => option.engine === 'seedance' && option.channelId === selection.channelId
          && option.channelUpdatedAt === selection.channelUpdatedAt && option.model === selection.model && option.operations.includes('frames'))) {
          throw new Error('所选渠道或模型不支持首帧图生，或者渠道已经更新')
        }
        const { editorialHash, requireEditorialVersion } = await import('./editorial-topics')
        const copy = await requireEditorialVersion(reference)
        const { getNewMediaRecord } = await import('./new-media-sqlite-store')
        const board = await getNewMediaRecord<import('./editorial-topics').EditorialStoryboardRecord>('editorial-storyboard', copy.draftId)
        if (reference.platform !== 'douyin' || !copy.hasStoryboard || !board || copy.publication
          || (revision ? !copy.videoAssetId || !board.storyboard.shots[revision.index] : board.storyboard.shots.length !== 1)) {
          throw new Error('请选择一镜样片或当前成片的单镜头重做')
        }
        const owner = BrowserWindow.fromWebContents(event.sender)
        if (!owner || owner.isDestroyed()) return
        const picked = await dialog.showOpenDialog(owner, {
          title: '为镜头选择本地首帧图片', properties: ['openFile'],
          filters: [{ name: '首帧图片', extensions: ['png', 'jpg', 'jpeg'] }],
        })
        if (picked.canceled || picked.filePaths.length !== 1 || grant.signal.aborted) return
        const { readEditorialFirstFrame } = await import('./editorial-first-frame')
        firstFrame = { ...await readEditorialFirstFrame(picked.filePaths[0]!), sourceHash: editorialHash(board.storyboard) }
        firstFrameName = (await import('node:path')).basename(picked.filePaths[0]!).replace(/[\r\n]/g, ' ').slice(0, 120)
      }
      await generateEditorialVideo(reference, selection, revision, {
        signal: grant.signal,
        isRevoked: () => grant.signal.aborted || event.sender.isDestroyed(),
        confirm: async ({ channelId, model, origin, shotCount, additionalFen, committedFen, limitFen, firstFrame: frame }) => {
          const owner = BrowserWindow.fromWebContents(event.sender)
          if (!owner || owner.isDestroyed()) return false
          const yuan = (fen: number) => (fen / 100).toFixed(2)
          const answer = await dialog.showMessageBox(owner, {
            type: 'warning',
            title: '确认 Seedance 外发与预算',
            message: '允许向 ' + origin + (frame ? ' 发送镜头提示词和所选首帧图片？' : ' 发送本稿件的镜头提示词？'),
            detail: channelId + ' · ' + model + ' · ' + shotCount + ' 个待提交镜头\n'
              + (frame ? '图片 ' + firstFrameName + ' · ' + frame.width + '×' + frame.height + ' · 摘要 ' + frame.sha256.slice(0, 12)
                + '\n方舟按首帧画幅生成，工作台再合成为竖屏。\n' : '')
              + '新增预留 ¥' + yuan(additionalFen) + '，已有预留 ¥' + yuan(committedFen)
              + '，本次作业上限 ¥' + yuan(limitFen) + '。实际费用以供应商账单为准。授权最长 1 小时。',
            buttons: ['取消', '授权并生成'], defaultId: 0, cancelId: 0, noLink: true,
          })
          return answer.response === 1
        },
      }, firstFrame)
    } finally {
      event.sender.removeListener('destroyed', revoke)
      seedanceApprovals.delete(key)
    }
  })
  handle(NEW_MEDIA_IPC_CHANNELS.GET_EDITORIAL_ASSET_URL, async (_: unknown, input: unknown, assetId: unknown) => {
    const v = await nmValidation()
    const reference = await editorialReference(v.assertPlainObject(input, '素材'))
    return (await import('./editorial-media')).getEditorialAssetUrl(reference, v.requireId(assetId, '素材'))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.EXPORT_EDITORIAL_VIDEO, async (event, input: unknown, assetId: unknown) => {
    const v = await nmValidation()
    const reference = await editorialReference(v.assertPlainObject(input, '成片'))
    const target = assetId === undefined ? undefined : v.requireId(assetId, '成片版本')
    const { requireEditorialVideoPath } = await import('./editorial-media')
    await requireEditorialVideoPath(reference, target)
    const owner = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow()
    const options = {
      title: '导出抖音成片',
      defaultPath: target ? '抖音成片-' + target.slice(0, 8) + '.mp4' : '抖音成片.mp4',
      filters: [{ name: 'MP4 视频', extensions: ['mp4'] }],
    }
    const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return false
    const path = await requireEditorialVideoPath(reference, target)
    await copyFile(path, result.filePath)
    return true
  })
  handle(NEW_MEDIA_IPC_CHANNELS.PREPARE_EDITORIAL_VIDEO_OWNER_REVIEW, async (_: unknown, input: unknown, assetId: unknown, projectId: unknown) => {
    const v = await nmValidation()
    const reference = await editorialReference(v.assertPlainObject(input, '成片审阅'))
    return (await import('./editorial-video-owner-review')).prepareEditorialVideoOwnerReview(
      reference, v.requireId(assetId, '成片版本'), v.requireId(projectId, 'Owner 项目'),
    )
  })
  const ownerReviewMessage = async (input: Record<string, unknown>) => {
    const { requireId } = await nmValidation()
    return { projectId: requireId(input.projectId, 'Owner 项目'), messageId: requireId(input.messageId, 'Owner 消息') }
  }
  handle(NEW_MEDIA_IPC_CHANNELS.GET_EDITORIAL_VIDEO_OWNER_REVIEWS, async (_: unknown, raw: unknown) => {
    const v = await nmValidation()
    const input = await ownerReviewMessage(v.assertPlainObject(raw, '成片审阅消息'))
    return (await import('./editorial-video-owner-review')).getEditorialVideoOwnerReviews(input)
  })
  handle(NEW_MEDIA_IPC_CHANNELS.DECIDE_EDITORIAL_VIDEO_OWNER_REVIEW, async (_: unknown, raw: unknown) => {
    const v = await nmValidation()
    const input = v.assertPlainObject(raw, '成片验收结论')
    return (await import('./editorial-video-owner-review')).decideEditorialVideoOwnerReview({
      ...await ownerReviewMessage(input),
      assetId: v.requireId(input.assetId, '成片版本'),
      verdict: v.requireEnum(input.verdict, ['approved', 'changes-requested'] as const, '成片验收结论'),
      note: input.note === undefined ? undefined : v.requireRichText(input.note, '验收备注', 2000),
    })
  })
  handle(NEW_MEDIA_IPC_CHANNELS.REPLACE_EDITORIAL_VIDEO_NARRATION, async (event, input: unknown) => {
    const v = await nmValidation()
    const reference = await editorialReference(v.assertPlainObject(input, '替换配音'))
    const { requireEditorialVersion } = await import('./editorial-topics')
    const copy = await requireEditorialVersion(reference)
    if (reference.platform !== 'douyin' || !copy.videoAssetId || copy.publication) throw new Error('该成片当前不可替换配音')
    const owner = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow()
    const options: OpenDialogOptions = {
      title: '选择本地配音文件',
      properties: ['openFile'],
      filters: [{ name: '配音音频', extensions: ['wav', 'mp3', 'm4a'] }],
    }
    const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length !== 1) return false
    await (await import('./editorial-media')).replaceEditorialVideoNarration(reference, result.filePaths[0]!)
    return true
  })
  const publishRequest = async (input: unknown, platform: string) => {
    const v = await nmValidation()
    const publish = v.assertPlainObject(input, '确认发布')
    if (publish.confirmed !== true || publish.platform !== platform) throw new Error('请确认发布平台')
    return { ...await editorialReference(publish), accountId: v.requireId(publish.accountId, '发布账号') }
  }
  handle(NEW_MEDIA_IPC_CHANNELS.PUBLISH_EDITORIAL_WECHAT, async (event, input: unknown) => {
    requireMainFrame(event)
    const request = await publishRequest(input, 'wechat-official-account')
    const { publishEditorialWechat } = await import('./editorial-wechat')
    const { editorialPreview, withPublicationConsent } = await import('./publication-consent')
    await withPublicationConsent(event, '确认发布到公众号', () => editorialPreview(request),
      check => publishEditorialWechat(request, check))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.REFRESH_EDITORIAL_WECHAT, async (_: unknown, topicId: unknown) => {
    const { requireId } = await nmValidation()
    await (await import('./editorial-wechat')).refreshEditorialWechat(requireId(topicId, '选题'))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.PUBLISH_EDITORIAL_DOUYIN, async (event, input: unknown) => {
    requireMainFrame(event)
    const request = await publishRequest(input, 'douyin')
    const { publishEditorialDouyin } = await import('./editorial-douyin')
    const { editorialPreview, withPublicationConsent } = await import('./publication-consent')
    await withPublicationConsent(event, '确认发布到抖音', () => editorialPreview(request),
      check => publishEditorialDouyin(request, check))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.RECONCILE_EDITORIAL_DOUYIN, async (_: unknown, topicId: unknown, itemId: unknown) => {
    const v = await nmValidation()
    await (await import('./editorial-douyin')).reconcileEditorialDouyin(
      v.requireId(topicId, '选题'), v.requireRichText(itemId, '抖音作品 ID', 2048),
    )
  })
  handle(NEW_MEDIA_IPC_CHANNELS.REFRESH_EDITORIAL_FEEDBACK, async (_: unknown, topicId: unknown) => {
    const { requireId } = await nmValidation()
    const id = requireId(topicId, '选题')
    const [{ refreshEditorialWechat }, { refreshEditorialDouyin }] = await Promise.all([import('./editorial-wechat'), import('./editorial-douyin')])
    await Promise.all([refreshEditorialWechat(id), refreshEditorialDouyin(id)])
  })
  handle(NEW_MEDIA_IPC_CHANNELS.IMPORT_EDITORIAL_DOUYIN_AUTH, async (event, input: unknown) => {
    const v = await nmValidation()
    const accountId = v.requireId(input, '抖音账号')
    const options: OpenDialogOptions = { title: '选择抖音开放平台授权文件', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] }
    const owner = event.sender ? BrowserWindow.fromWebContents(event.sender) : undefined
    const selection = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    const path = selection.filePaths[0]
    if (selection.canceled || !path) return false
    if ((await stat(path)).size > 8192) throw new Error('授权文件过大')
    let raw: unknown
    try { raw = JSON.parse(await readFile(path, 'utf8')) }
    catch { throw new Error('无法解析抖音授权 JSON 文件') }
    const data = v.assertPlainObject(raw, '抖音授权')
    const { importDouyinAuthorization } = await import('./new-media-account-service')
    await importDouyinAuthorization(accountId, v.requireId(data.client_key, 'client_key'), v.requireRichText(data.refresh_token, 'refresh_token', 2048))
    return true
  })
  handle(NEW_MEDIA_IPC_CHANNELS.PREPARE_EDITORIAL_XHS, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const data = v.assertPlainObject(input, '小红书发布准备')
    await (await import('./editorial-xiaohongshu')).prepareEditorialXiaohongshu({
      ...await editorialReference(data), accountId: v.requireId(data.accountId, '发布账号'),
    }, data.fill === true)
  })
  handle(NEW_MEDIA_IPC_CHANNELS.RECORD_EDITORIAL_XHS_FEEDBACK, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const data = v.assertPlainObject(input, '小红书回执')
    const args = v.assertPlainObject(data.metrics, '作品指标')
    const metrics: Record<string, number> = {}
    for (const key of ['view_count', 'like_count', 'comment_count', 'collect_count', 'share_count']) {
      const value = args[key]
      if (value === undefined) continue
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('作品指标需为非负整数')
      metrics[key] = value
    }
    if (!Array.isArray(data.commentTexts) || data.commentTexts.length > 60) throw new Error('每次最多输入 60 条评论')
    await (await import('./editorial-xiaohongshu')).recordEditorialXiaohongshu({
      ...await editorialReference(data), accountId: v.requireId(data.accountId, '发布账号'),
      url: v.requireRichText(data.url, '作品链接', 2048), metrics,
      commentTexts: data.commentTexts.map(value => v.requireRichText(value, '评论', 1000)),
    })
  })

  handle(NEW_MEDIA_IPC_CHANNELS.LIST_DRAFTS, async () => {
    const { listContentDrafts } = await import('./content-operations')
    return listContentDrafts()
  })
  handle(NEW_MEDIA_IPC_CHANNELS.GET_DIRECTOR_DESIGN_PREVIEW, async (_: unknown, draftId: unknown) => {
    const v = await nmValidation()
    return (await import('./director-design')).getDirectorDesignPreview(v.requireId(draftId, 'draftId'))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.CREATE_DRAFT, async (_: unknown, sourceText: unknown, platforms: unknown) => {
    const v = await nmValidation()
    const text = v.requireRichText(sourceText, 'sourceText', v.NEW_MEDIA_LIMITS.sourceText)
    const list = v.requireStringArray(platforms, 'platforms', { maxItems: 2, maxItemLength: 32 })
    const selected = list.map(v.requireOutboundPlatform)
    const { createContentDraft } = await import('./content-operations')
    return createContentDraft(text, selected)
  })
  handle(NEW_MEDIA_IPC_CHANNELS.SAVE_DOUYIN_DRAFT, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const draft = v.assertPlainObject(input, '抖音草稿')
    return (await import('./douyin-operations')).saveDouyinDraft({
      draftId: v.optionalId(draft.draftId, 'draftId'),
      title: v.requireRichText(draft.title, '标题', 200),
      caption: v.requireRichText(draft.caption, '发布文案', 5000),
      script: v.requireRichText(draft.script, '拍摄脚本', 20000),
      hashtags: v.requireStringArray(draft.hashtags, '话题', { allowEmpty: true }),
    })
  })
  handle(NEW_MEDIA_IPC_CHANNELS.LIST_DOUYIN_PUBLICATIONS, async () => (await import('./douyin-operations')).listDouyinPublications())
  handle(NEW_MEDIA_IPC_CHANNELS.PLAN_DOUYIN_PUBLICATION, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const plan = v.assertPlainObject(input, '抖音发布计划')
    return (await import('./douyin-operations')).planDouyinPublication({
      draftId: v.requireId(plan.draftId, 'draftId'),
      draftRevision: v.optionalId(plan.draftRevision, 'draftRevision'),
      accountId: v.requireId(plan.accountId, 'accountId'),
      scheduledAt: plan.scheduledAt === undefined ? undefined : v.requireFutureTimestamp(plan.scheduledAt, '计划发布时间'),
    })
  })
  handle(NEW_MEDIA_IPC_CHANNELS.RECORD_DOUYIN_PUBLICATION, async (_: unknown, draftId: unknown, accountId: unknown, url: unknown, digest: unknown) => {
    const { requireId } = await nmValidation()
    return (await import('./douyin-operations')).recordDouyinPublication(requireId(draftId, 'draftId'), requireId(accountId, 'accountId'), url, digest)
  })
  handle(NEW_MEDIA_IPC_CHANNELS.RECORD_DOUYIN_METRICS, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const data = v.assertPlainObject(input, '抖音作品数据')
    return (await import('./douyin-operations')).recordDouyinMetrics({
      draftId: v.requireId(data.draftId, 'draftId'),
      views: v.requireFiniteNumber(data.views, '播放'),
      likes: v.requireFiniteNumber(data.likes, '点赞'),
      comments: v.requireFiniteNumber(data.comments, '评论'),
      shares: v.requireFiniteNumber(data.shares, '分享'),
    })
  })
  handle(NEW_MEDIA_IPC_CHANNELS.EXPORT_DOUYIN_COVER, async (event, draftId: unknown, assetId: unknown) => {
    const { requireId } = await nmValidation()
    const id = requireId(draftId, 'draftId')
    const { readDirectorDesign } = await import('./director-design')
    const { asset, png } = await readDirectorDesign(requireId(assetId, 'assetId'))
    const { getDirectorPlan } = await import('./director-workflow')
    if (asset.draftId !== id || asset.role !== 'cover' || (await getDirectorPlan(asset.planId)).channel !== 'douyin') {
      throw new Error('封面与当前抖音草稿不匹配')
    }
    const owner = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow()
    const options = { title: '保存抖音封面', defaultPath: '抖音封面.png', filters: [{ name: 'PNG 图片', extensions: ['png'] }] }
    const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return false
    await writeFile(result.filePath, png)
    return true
  })
  handle(NEW_MEDIA_IPC_CHANNELS.LIST_PUBLICATION_JOBS, async () => {
    const { listPublicationJobs } = await import('./content-operations')
    return listPublicationJobs()
  })
  handle(NEW_MEDIA_IPC_CHANNELS.SCHEDULE_PUBLICATION, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    const draftId = v.requireId(payload.draftId, 'draftId')
    const platform = v.requireOutboundPlatform(payload.platform)
    const accountId = v.requireId(payload.accountId, 'accountId')
    const scheduledAt = v.requireFutureTimestamp(payload.scheduledAt, 'scheduledAt')
    const { schedulePublication } = await import('./content-operations')
    return schedulePublication({ draftId, platform, accountId, scheduledAt })
  })
  handle(NEW_MEDIA_IPC_CHANNELS.LIST_ENGAGEMENTS, async () => (await import('./community-listening')).listEngagements())
  handle(NEW_MEDIA_IPC_CHANNELS.INGEST_ENGAGEMENT, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    const platform = v.requirePlatform(payload.platform)
    const channel = v.requireEnum(payload.channel, ['comment', 'direct-message'] as const, 'channel')
    const author = v.requireString(payload.author, 'author', v.NEW_MEDIA_LIMITS.shortText)
    const text = v.requireRichText(payload.text, 'text', v.NEW_MEDIA_LIMITS.bodyText)
    return (await import('./community-listening')).ingestEngagement({ platform: platform as import('@gravitas/shared').NewMediaPlatform, channel, author, text })
  })
  handle(NEW_MEDIA_IPC_CHANNELS.CREATE_REPLY_DRAFT, async (_: unknown, engagementId: unknown) => {
    const { requireId } = await nmValidation()
    return (await import('./community-listening')).createReplyDraft(requireId(engagementId, 'engagementId'))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.LIST_LISTENING_QUERIES, async () => (await import('./community-listening')).listListeningQueries())
  handle(NEW_MEDIA_IPC_CHANNELS.CREATE_LISTENING_QUERY, async (_: unknown, keywords: unknown) => {
    const v = await nmValidation()
    return (await import('./community-listening')).createListeningQuery(v.requireStringArray(keywords, 'keywords'))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.LIST_MENTIONS, async (_: unknown, queryId: unknown) => {
    const { optionalId } = await nmValidation()
    return (await import('./community-listening')).listMentions(optionalId(queryId, 'queryId'))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.INGEST_MENTION, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    const queryId = v.requireId(payload.queryId, 'queryId')
    const platform = v.requirePlatform(payload.platform)
    const sourceUrl = v.requireHttpUrl(payload.sourceUrl, 'sourceUrl')
    const text = v.requireRichText(payload.text, 'text', v.NEW_MEDIA_LIMITS.bodyText)
    return (await import('./community-listening')).ingestMention({ queryId, platform: platform as import('@gravitas/shared').NewMediaPlatform, sourceUrl, text })
  })
  handle(NEW_MEDIA_IPC_CHANNELS.GET_LISTENING_DIGEST, async (_: unknown, queryId: unknown) => {
    const { requireId } = await nmValidation()
    return (await import('./community-listening')).getListeningDigest(requireId(queryId, 'queryId'))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.LIST_METRIC_SNAPSHOTS, async () => (await import('./analytics-trends')).listMetricSnapshots())
  handle(NEW_MEDIA_IPC_CHANNELS.INGEST_METRIC_SNAPSHOT, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    return (await import('./analytics-trends')).ingestMetricSnapshot({
      platform: v.requirePlatform(payload.platform),
      contentId: v.requireId(payload.contentId, 'contentId'),
      capturedAt: v.requireTimestamp(payload.capturedAt, 'capturedAt'),
      impressions: v.requireFiniteNumber(payload.impressions, 'impressions', { min: 0 }),
      engagements: v.requireFiniteNumber(payload.engagements, 'engagements', { min: 0 }),
      followersGained: v.requireFiniteNumber(payload.followersGained, 'followersGained', { min: 0 }),
    })
  })
  handle(NEW_MEDIA_IPC_CHANNELS.GET_SOCIAL_REPORT, async (_: unknown, periodStart: unknown, periodEnd: unknown) => {
    const v = await nmValidation()
    return (await import('./analytics-trends')).getSocialReport(
      v.requireTimestamp(periodStart, 'periodStart'),
      v.requireTimestamp(periodEnd, 'periodEnd'),
    )
  })
  handle(NEW_MEDIA_IPC_CHANNELS.LIST_TRENDS, async () => (await import('./analytics-trends')).listTrends())
  handle(NEW_MEDIA_IPC_CHANNELS.INGEST_TREND, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    return (await import('./analytics-trends')).ingestTrend({
      title: v.requireString(payload.title, 'title', v.NEW_MEDIA_LIMITS.shortText),
      summary: v.requireRichText(payload.summary, 'summary', v.NEW_MEDIA_LIMITS.summary),
      source: v.requireString(payload.source, 'source', v.NEW_MEDIA_LIMITS.shortText),
      observedAt: v.requireTimestamp(payload.observedAt, 'observedAt'),
      heat: v.requireFiniteNumber(payload.heat, 'heat', { min: 0, max: 100 }),
      risk: v.requireEnum(payload.risk, ['low', 'medium', 'high'] as const, 'risk'),
      relatedKeywords: v.requireStringArray(payload.relatedKeywords, 'relatedKeywords', { allowEmpty: true }),
    })
  })
  handle(NEW_MEDIA_IPC_CHANNELS.GET_TREND_OPPORTUNITIES, async (_: unknown, keywords: unknown) => {
    const { requireStringArray } = await nmValidation()
    return (await import('./analytics-trends')).getTrendOpportunities(requireStringArray(keywords, 'keywords'))
  })

  handle(NEW_MEDIA_IPC_CHANNELS.LIST_CONTROLLED_ACTIONS, async () => {
    const { listControlledActions } = await import('./controlled-actions')
    return listControlledActions()
  })
  handle(NEW_MEDIA_IPC_CHANNELS.REQUEST_CONTROLLED_ACTION, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    return (await import('./controlled-actions')).requestControlledAction({
      kind: v.requireEnum(payload.kind, ['publish', 'send-reply'] as const, 'kind'),
      platform: v.requireOutboundPlatform(payload.platform),
      targetId: v.requireId(payload.targetId, 'targetId'),
      summary: v.requireString(payload.summary, 'summary', v.NEW_MEDIA_LIMITS.summary),
      // 发布执行器必须靠 accountId 解析凭据；缺了会在执行阶段才失败，因此在这里透传。
      accountId: v.optionalId(payload.accountId, 'accountId'),
    })
  })
  handle(NEW_MEDIA_IPC_CHANNELS.APPROVE_CONTROLLED_ACTION, async (_: unknown, actionId: unknown) => {
    const v = await nmValidation()
    return (await import('./controlled-actions')).approveControlledAction(v.requireId(actionId, 'actionId'))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.REJECT_CONTROLLED_ACTION, async (_: unknown, actionId: unknown, reason: unknown) => {
    const v = await nmValidation()
    return (await import('./controlled-actions')).rejectControlledAction(
      v.requireId(actionId, 'actionId'),
      v.requireRichText(reason, 'reason', v.NEW_MEDIA_LIMITS.summary),
    )
  })
  handle(NEW_MEDIA_IPC_CHANNELS.SIMULATE_CONTROLLED_ACTION, async (_: unknown, actionId: unknown) => {
    const { requireId } = await nmValidation()
    return (await import('./controlled-actions')).simulateControlledAction(requireId(actionId, 'actionId'))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.GET_CONTROLLED_ACTION_AUDIT, async (_: unknown, actionId: unknown) => {
    const { requireId } = await nmValidation()
    return (await import('./controlled-actions')).getControlledActionAudit(requireId(actionId, 'actionId'))
  })

  // ===== 受控外发真实执行门控（P2-06） =====
  // 只有 approved 状态可以进入执行；执行器缺失时保持 approved 并明确报错。
  handle(NEW_MEDIA_IPC_CHANNELS.LIST_CONTROLLED_EXECUTORS, async () => (await import('./new-media-controlled-executor')).listControlledActionExecutors())

  handle(NEW_MEDIA_IPC_CHANNELS.EXECUTE_CONTROLLED_ACTION, async (event, actionId: unknown) => {
    requireMainFrame(event)
    const id = (await nmValidation()).requireId(actionId, 'actionId')
    const actions = await import('./controlled-actions')
    const { actionPreview, withPublicationConsent } = await import('./publication-consent')
    return withPublicationConsent(event, '确认执行外发', () => actionPreview(id), check => actions.executeControlledAction(id, undefined, check))
  })

  handle(NEW_MEDIA_IPC_CHANNELS.RECONCILE_CONTROLLED_EXECUTION, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    const actionId = v.requireId(payload.actionId, 'actionId')
    const note = v.requireRichText(payload.note, 'note', v.NEW_MEDIA_LIMITS.summary)
    if (typeof payload.platformAccepted !== 'boolean') throw new Error('platformAccepted 必须是布尔值')
    return (await import('./controlled-actions')).reconcileControlledExecution(actionId, { note, platformAccepted: payload.platformAccepted })
  })

  handle(NEW_MEDIA_IPC_CHANNELS.RETRY_CONTROLLED_EXECUTION, async (event, actionId: unknown) => {
    requireMainFrame(event)
    const id = (await nmValidation()).requireId(actionId, 'actionId')
    const actions = await import('./controlled-actions')
    const { actionPreview, withPublicationConsent } = await import('./publication-consent')
    return withPublicationConsent(event, '确认重新外发', () => actionPreview(id), check => actions.retryControlledExecution(id, check))
  })

  // ===== 微信发布状态（P2-05） =====
  handle(NEW_MEDIA_IPC_CHANNELS.LIST_WECHAT_PUBLISHES, async (_: unknown, accountId: unknown) => {
    const { optionalId } = await nmValidation()
    return (await import('./adapters/wechat-direct-publish-service')).listWechatPublishes(optionalId(accountId, 'accountId'))
  })

  handle(NEW_MEDIA_IPC_CHANNELS.POLL_WECHAT_PUBLISH, async (_: unknown, publishRecordId: unknown) => {
    const { requireId } = await nmValidation()
    const resolved = requireId(publishRecordId, 'publishRecordId')
    const service = await import('./adapters/wechat-direct-publish-service')
    const record = await service.getWechatPublish(resolved)
    if (!record) throw new Error('发布记录不存在')
    const account = await (await import('./new-media-account-service')).getNewMediaAccount(record.accountId)
    if (!account?.credentialRef) throw new Error('账号缺少凭据，无法查询发布状态')
    return service.pollWechatPublishStatus({ credentialRef: account.credentialRef, accountId: record.accountId }, resolved)
  })

  handle(NEW_MEDIA_IPC_CHANNELS.RECONCILE_WECHAT_SUBMIT, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    const publishRecordId = v.requireId(payload.publishRecordId, 'publishRecordId')
    const note = v.requireRichText(payload.note, 'note', v.NEW_MEDIA_LIMITS.summary)
    if (typeof payload.platformAccepted !== 'boolean') throw new Error('platformAccepted 必须是布尔值')
    const publishId = payload.publishId === undefined ? undefined : v.requireId(payload.publishId, 'publishId')
    const service = await import('./adapters/wechat-direct-publish-service')
    const record = await service.getWechatPublish(publishRecordId)
    if (!record) throw new Error('发布记录不存在')
    const account = await (await import('./new-media-account-service')).getNewMediaAccount(record.accountId)
    if (!account?.credentialRef) throw new Error('账号缺少凭据')
    return service.reconcileWechatSubmit({ credentialRef: account.credentialRef, accountId: record.accountId }, publishRecordId, {
      platformAccepted: payload.platformAccepted, publishId, note,
    })
  })

  // 主进程通过系统文件选择器读取密钥；不接受渲染进程传入路径或密钥。
  handle(NEW_MEDIA_IPC_CHANNELS.IMPORT_WECHAT_CREDENTIAL, async (event, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    const accountId = v.requireId(payload.accountId, 'accountId')
    const accountType = v.requireEnum(payload.accountType, ['subscription', 'service', 'test'] as const, 'accountType')
    const verificationStatus = v.requireEnum(payload.verificationStatus, ['verified', 'unverified'] as const, 'verificationStatus')
    if (typeof payload.ipWhitelistConfigured !== 'boolean') throw new Error('ipWhitelistConfigured 必须是布尔值')
    const { getWechatAccountRevocationVersion } = await import('./wechat-account-lock')
    const revocationVersion = getWechatAccountRevocationVersion(accountId)
    const options: OpenDialogOptions = { title: '选择公众号凭据 JSON 文件', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] }
    const owner = event.sender ? BrowserWindow.fromWebContents(event.sender) : undefined
    const selected = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    if (selected.canceled || !selected.filePaths[0]) return { canceled: true }
    const service = await import('./adapters/wechat-credential-import')
    const account = await service.importWechatCredentialFile(accountId, selected.filePaths[0], { accountType, verificationStatus, ipWhitelistConfigured: payload.ipWhitelistConfigured }, { expectedRevocationVersion: revocationVersion })
    return { canceled: false, account }
  })

  // 用户在工作台选中账号、审核文案和封面后显式同步，不提交发布。
  handle(NEW_MEDIA_IPC_CHANNELS.SYNC_DIRECTOR_WECHAT_DRAFT, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    const service = await import('./wechat-director-sync')
    return service.syncDirectorWechatDraft({ draftId: v.requireId(payload.draftId, 'draftId'), accountId: v.requireId(payload.accountId, 'accountId'), assetId: v.requireId(payload.assetId, 'assetId') })
  })

  handle(NEW_MEDIA_IPC_CHANNELS.GET_DIRECTOR_WECHAT_SYNC_STATUS, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    return (await import('./wechat-director-sync')).getWechatDirectorSyncStatus(v.requireId(payload.draftId, 'draftId'), v.requireId(payload.accountId, 'accountId'))
  })

  // 发布审批需要 wechat-draft 记录 ID；工作台刷新后从这里取回。
  handle(NEW_MEDIA_IPC_CHANNELS.GET_DIRECTOR_WECHAT_SYNC_DETAIL, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    return (await import('./wechat-director-sync')).getWechatDirectorSyncDetail(v.requireId(payload.draftId, 'draftId'), v.requireId(payload.accountId, 'accountId'))
  })

  handle(NEW_MEDIA_IPC_CHANNELS.CONFIRM_DIRECTOR_WECHAT_NOT_CREATED, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    if (payload.confirmed !== true) throw new Error('请先在公众号草稿箱确认未创建')
    return (await import('./wechat-director-sync')).confirmWechatDraftNotCreated(v.requireId(payload.draftId, 'draftId'), v.requireId(payload.accountId, 'accountId'))
  })

  // 用 stable token 校验微信凭据并连接账号（用户显式触发；会产生真实网络请求）。
  handle(NEW_MEDIA_IPC_CHANNELS.CONNECT_WECHAT_DIRECT, async (_: unknown, accountId: unknown) => {
    const { requireId } = await nmValidation()
    return (await import('./new-media-account-service')).connectWechatDirectAccount(requireId(accountId, 'accountId'))
  })

  // ===== 微信分析数据同步（P2-07） =====
  handle(NEW_MEDIA_IPC_CHANNELS.SYNC_WECHAT_USER_METRICS, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    const result = await import('./adapters/wechat-direct-analytics-service')
    const account = await (await import('./new-media-account-service')).getNewMediaAccount(v.requireId(payload.accountId, 'accountId'))
    if (!account) throw new Error('账号不存在')
    if (account.platform !== 'wechat-official-account') throw new Error('仅支持微信公众号账号')
    if (!account.credentialRef) throw new Error('账号尚未配置凭据，无法同步分析数据')
    return result.syncWechatUserMetrics(
      { credentialRef: account.credentialRef, accountId: account.id },
      {
        source: v.requireEnum(payload.source, ['usersummary', 'usercumulate'] as const, 'source'),
        beginDate: v.requireString(payload.beginDate, 'beginDate', 10),
        endDate: v.requireString(payload.endDate, 'endDate', 10),
      },
    )
  })

  handle(NEW_MEDIA_IPC_CHANNELS.SYNC_WECHAT_ARTICLE_METRICS, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    const result = await import('./adapters/wechat-direct-analytics-service')
    const account = await (await import('./new-media-account-service')).getNewMediaAccount(v.requireId(payload.accountId, 'accountId'))
    if (!account) throw new Error('账号不存在')
    if (account.platform !== 'wechat-official-account') throw new Error('仅支持微信公众号账号')
    if (!account.credentialRef) throw new Error('账号尚未配置凭据，无法同步分析数据')
    return result.syncWechatArticleMetrics(
      { credentialRef: account.credentialRef, accountId: account.id },
      {
        source: v.requireEnum(payload.source, ['articletotal', 'articlesummary'] as const, 'source'),
        beginDate: v.requireString(payload.beginDate, 'beginDate', 10),
        endDate: v.requireString(payload.endDate, 'endDate', 10),
      },
    )
  })

  handle(NEW_MEDIA_IPC_CHANNELS.GET_WECHAT_ANALYTICS_OVERVIEW, async (_: unknown, accountId: unknown) => {
    const { requireId } = await nmValidation()
    return (await import('./adapters/wechat-direct-analytics-service')).getWechatAnalyticsOverview(requireId(accountId, 'accountId'))
  })

  // ===== 微信留言只读同步（P2-08） =====
  handle(NEW_MEDIA_IPC_CHANNELS.SYNC_WECHAT_COMMENTS, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    const service = await import('./adapters/wechat-direct-comment-service')
    const accountService = await import('./new-media-account-service')
    const account = await accountService.getNewMediaAccount(v.requireId(payload.accountId, 'accountId'))
    if (!account) throw new Error('账号不存在')
    if (!service.isWechatCommentSyncEnabled(account)) throw new Error('留言同步未启用：需要账号已连接且观察到留言接口权限')
    if (!account.credentialRef) throw new Error('账号尚未配置凭据')
    return service.syncWechatComments(
      { credentialRef: account.credentialRef, accountId: account.id },
      {
        msgDataId: v.requireId(payload.msgDataId, 'msgDataId'),
        articleIndex: typeof payload.articleIndex === 'number' && Number.isInteger(payload.articleIndex) && payload.articleIndex >= 0 ? payload.articleIndex : 0,
        limit: typeof payload.limit === 'number' && Number.isInteger(payload.limit) && payload.limit > 0 ? payload.limit : undefined,
      },
    )
  })

  handle(NEW_MEDIA_IPC_CHANNELS.LIST_WECHAT_COMMENTS, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    const { listWechatComments } = await import('./adapters/wechat-direct-comment-service')
    return listWechatComments(v.requireId(payload.accountId, 'accountId'), v.optionalId(payload.msgDataId, 'msgDataId'))
  })

  // ===== 自动化排程（P4-10）：只生成待审批动作 =====
  handle(NEW_MEDIA_IPC_CHANNELS.LIST_AUTOMATION_RULES, async () => (await import('./new-media-automation-scheduler')).listAutomationRules())
  handle(NEW_MEDIA_IPC_CHANNELS.CREATE_AUTOMATION_RULE, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    const cadence = v.assertPlainObject(payload.cadence, 'cadence')
    return (await import('./new-media-automation-scheduler')).createAutomationRule({
      accountId: v.requireId(payload.accountId, 'accountId'),
      platform: v.requireOutboundPlatform(payload.platform),
      kind: v.requireEnum(payload.kind, ['publish', 'send-reply'] as const, 'kind'),
      targetId: v.requireId(payload.targetId, 'targetId'),
      summaryTemplate: v.requireString(payload.summaryTemplate, 'summaryTemplate', v.NEW_MEDIA_LIMITS.summary),
      cadence: cadence.type === 'daily'
        ? { type: 'daily', timeOfDay: v.requireString(cadence.timeOfDay, 'timeOfDay', 5) }
        : { type: 'intervalHours', hours: v.requireFiniteNumber(cadence.hours, 'hours', { min: 1, max: 720 }) },
      firstRunAt: payload.firstRunAt === undefined ? undefined : v.requireTimestamp(payload.firstRunAt, 'firstRunAt'),
    })
  })
  handle(NEW_MEDIA_IPC_CHANNELS.SET_AUTOMATION_RULE_ENABLED, async (_: unknown, ruleId: unknown, enabled: unknown, reason: unknown) => {
    const v = await nmValidation()
    if (typeof enabled !== 'boolean') throw new Error('enabled 必须是布尔值')
    return (await import('./new-media-automation-scheduler')).setAutomationRuleEnabled(
      v.requireId(ruleId, 'ruleId'), enabled, reason === undefined ? undefined : v.requireString(reason, 'reason', v.NEW_MEDIA_LIMITS.summary),
    )
  })
  handle(NEW_MEDIA_IPC_CHANNELS.DELETE_AUTOMATION_RULE, async (_: unknown, ruleId: unknown) => {
    const { requireId } = await nmValidation()
    return (await import('./new-media-automation-scheduler')).deleteAutomationRule(requireId(ruleId, 'ruleId'))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.LIST_AUTOMATION_RUNS, async (_: unknown, ruleId: unknown) => {
    const { optionalId } = await nmValidation()
    return (await import('./new-media-automation-scheduler')).listAutomationRuns(optionalId(ruleId, 'ruleId'))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.TICK_AUTOMATIONS, async () => (await import('./new-media-automation-scheduler')).tickNewMediaAutomations())

  handle(NEW_MEDIA_IPC_CHANNELS.LIST_ACCOUNTS, async () => (await import('./new-media-account-service')).listNewMediaAccounts())
  handle(NEW_MEDIA_IPC_CHANNELS.CREATE_ACCOUNT, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    return (await import('./new-media-account-service')).createNewMediaAccount({
      platform: v.requirePlatform(payload.platform),
      displayName: v.requireString(payload.displayName, 'displayName', v.NEW_MEDIA_LIMITS.shortText),
      douyinHandle: v.optionalId(payload.douyinHandle, '抖音号'),
    })
  })
  handle(NEW_MEDIA_IPC_CHANNELS.UPDATE_DOUYIN_ACCOUNT, async (_: unknown, accountId: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, '抖音账号档案')
    return (await import('./new-media-account-service')).updateDouyinAccount(v.requireId(accountId, 'accountId'), {
      displayName: v.requireString(payload.displayName, 'displayName', v.NEW_MEDIA_LIMITS.shortText),
      douyinHandle: v.optionalId(payload.douyinHandle, '抖音号'),
    })
  })
  handle(NEW_MEDIA_IPC_CHANNELS.BEGIN_ACCOUNT_AUTHORIZATION, async (_: unknown, accountId: unknown) => {
    const { requireId } = await nmValidation()
    return (await import('./new-media-account-service')).beginNewMediaAccountAuthorization(requireId(accountId, 'accountId'))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.VALIDATE_ACCOUNT, async (_: unknown, accountId: unknown) => {
    const { requireId } = await nmValidation()
    return (await import('./new-media-account-service')).validateNewMediaAccount(requireId(accountId, 'accountId'))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.DISCONNECT_ACCOUNT, async (_: unknown, accountId: unknown) => {
    const { requireId } = await nmValidation()
    return (await import('./new-media-account-service')).disconnectNewMediaAccount(requireId(accountId, 'accountId'))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.REMOVE_ACCOUNT, async (_: unknown, accountId: unknown) => {
    const { requireId } = await nmValidation()
    return (await import('./new-media-account-service')).removeNewMediaAccount(requireId(accountId, 'accountId'))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.GET_ACCOUNT_AUDIT, async (_: unknown, accountId: unknown) => {
    const { requireId } = await nmValidation()
    return (await import('./new-media-account-service')).getNewMediaAccountAudit(requireId(accountId, 'accountId'))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.GET_ADAPTER_INFO, async (_: unknown, platform: unknown) => {
    const { requirePlatform } = await nmValidation()
    const resolved = requirePlatform(platform) as import('@gravitas/shared').NewMediaPlatform
    const { adapterInfo } = await import('./platform-adapter')
    const { getPlatformAdapterRegistry } = await import('./platform-adapter-registry')
    return adapterInfo(getPlatformAdapterRegistry().get(resolved))
  })
  handle(NEW_MEDIA_IPC_CHANNELS.GET_SCHEMA_INFO, async () => (await import('./new-media-sqlite-store')).getNewMediaSchemaInfo())

  // 只读：返回账号最近一次能力协商结果与账号档案（均不含凭据）。
  // AppSecret 等敏感材料仅由主进程在系统选择器选择的文件中读取。
  handle(NEW_MEDIA_IPC_CHANNELS.GET_ACCOUNT_CAPABILITIES, async (_: unknown, accountId: unknown) => {
    const { requireId } = await nmValidation()
    const resolved = requireId(accountId, 'accountId')
    const service = await import('./new-media-account-service')
    return {
      capabilities: await service.getNewMediaAccountCapabilityStates(resolved),
      profile: await service.getNewMediaAccountProfile(resolved) ?? null,
    }
  })

  handle(NEW_MEDIA_IPC_CHANNELS.LIST_XHS_HANDOFFS, async () => (await import('./xiaohongshu-handoff')).listXiaohongshuHandoffs())
  handle(NEW_MEDIA_IPC_CHANNELS.LIST_SERIES_PLANS, async () => (await import('./series-plan')).listSeriesPlans())
  handle(NEW_MEDIA_IPC_CHANNELS.CONFIRM_SERIES_PLAN, async (_: unknown, planId: unknown) => {
    const id = (await nmValidation()).requireId(planId, 'planId')
    return (await import('./series-plan')).confirmSeriesPlan(id)
  })
  handle(NEW_MEDIA_IPC_CHANNELS.PREPARE_XHS_HANDOFF, async (_: unknown, draftId: unknown, accountId: unknown, expectedDesignAssetId: unknown) => {
    const v = await nmValidation()
    const expected = expectedDesignAssetId === undefined || expectedDesignAssetId === null ? expectedDesignAssetId : v.requireId(expectedDesignAssetId, 'expectedDesignAssetId')
    return (await import('./xiaohongshu-handoff')).prepareXiaohongshuHandoff(
      v.requireId(draftId, 'draftId'),
      v.requireId(accountId, 'accountId'),
      expected,
    )
  })
  handle(NEW_MEDIA_IPC_CHANNELS.OPEN_XHS_DRAFT_BROWSER, async (_: unknown, handoffId: unknown) => {
    const id = (await nmValidation()).requireId(handoffId, 'handoffId')
    await (await import('./xiaohongshu-draft-browser')).openXiaohongshuDraftBrowser(id)
  })
  handle(NEW_MEDIA_IPC_CHANNELS.UPLOAD_XHS_COVER, async (_: unknown, handoffId: unknown) => {
    const id = (await nmValidation()).requireId(handoffId, 'handoffId')
    await (await import('./xiaohongshu-draft-browser')).uploadXiaohongshuCover(id)
  })
  handle(NEW_MEDIA_IPC_CHANNELS.FILL_XHS_DRAFT_BROWSER, async (_: unknown, handoffId: unknown) => {
    const id = (await nmValidation()).requireId(handoffId, 'handoffId')
    await (await import('./xiaohongshu-draft-browser')).operateXiaohongshuDraftBrowser(id, 'fill')
  })
  handle(NEW_MEDIA_IPC_CHANNELS.VERIFY_XHS_DRAFT_BROWSER, async (_: unknown, handoffId: unknown) => {
    const id = (await nmValidation()).requireId(handoffId, 'handoffId')
    await (await import('./xiaohongshu-draft-browser')).operateXiaohongshuDraftBrowser(id, 'verify')
  })

  handle(NEW_MEDIA_IPC_CHANNELS.EXPORT_XHS_COVER, async (event, handoffId: unknown) => {
    const id = (await nmValidation()).requireId(handoffId, 'handoffId')
    const png = await (await import('./xiaohongshu-handoff')).readXiaohongshuHandoffCover(id)
    const owner = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow()
    const options = { title: '保存小红书封面', defaultPath: '小红书封面.png', filters: [{ name: 'PNG 图片', extensions: ['png'] }] }
    const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return false
    await writeFile(result.filePath, png)
    return true
  })
  handle(NEW_MEDIA_IPC_CHANNELS.EXPORT_XHS_HANDOFF, async (event, handoffId: unknown) => {
    const resolvedHandoffId = (await nmValidation()).requireId(handoffId, 'handoffId')
    const service = await import('./xiaohongshu-handoff')
    const handoff = (await service.listXiaohongshuHandoffs()).find((item) => item.id === resolvedHandoffId)
    if (!handoff) throw new Error('小红书发布交接不存在')
    const owner = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow()
    const options = {
      title: '导出小红书发布交付包',
      defaultPath: handoff.packageFileName,
      filters: [{ name: 'ZIP 交付包', extensions: ['zip'] }],
    }
    const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { canceled: true }
    const exported = await service.exportXiaohongshuHandoff(resolvedHandoffId, result.filePath)
    return { canceled: false, fileName: exported.packageFileName, sha256: exported.packageSha256 }
  })
  handle(NEW_MEDIA_IPC_CHANNELS.CONFIRM_XHS_PUBLISHED, async (_: unknown, handoffId: unknown, actor: unknown) => {
    const v = await nmValidation()
    return (await import('./xiaohongshu-handoff')).confirmXiaohongshuPublished(
      v.requireId(handoffId, 'handoffId'),
      v.requireString(actor, 'actor', v.NEW_MEDIA_LIMITS.shortText),
    )
  })
  handle(NEW_MEDIA_IPC_CHANNELS.GET_XHS_HANDOFF_AUDIT, async (_: unknown, handoffId: unknown) => {
    const { requireId } = await nmValidation()
    return (await import('./xiaohongshu-handoff')).getXiaohongshuHandoffAudit(requireId(handoffId, 'handoffId'))
  })

  // ===== 小红书官方报表导入（无平台网络请求） =====
  handle(NEW_MEDIA_IPC_CHANNELS.LIST_IMPORT_CONTRACTS, async () => (await import('./new-media-import-contract')).NEW_MEDIA_IMPORT_CONTRACTS)

  handle(NEW_MEDIA_IPC_CHANNELS.PICK_REPORT_FILE, async (event, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    const sourceKind = v.requireEnum(payload.sourceKind, ['xiaohongshu-professional', 'xiaohongshu-pugongying', 'xiaohongshu-juguang'] as const, 'sourceKind')
    const accountId = v.requireId(payload.accountId, 'accountId')
    const owner = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow()
    return (await import('./new-media-import-ipc')).pickAndPreviewReportFile({ sourceKind, accountId, owner })
  })

  handle(NEW_MEDIA_IPC_CHANNELS.CANCEL_IMPORT_PREVIEW, async (_: unknown, token: unknown) => {
    const { requireId } = await nmValidation()
    ;(await import('./new-media-import-ipc')).clearPendingImport(requireId(token, 'token'))
  })

  handle(NEW_MEDIA_IPC_CHANNELS.COMMIT_REPORT_IMPORT, async (_: unknown, input: unknown) => {
    const v = await nmValidation()
    const payload = v.assertPlainObject(input, 'input')
    const token = v.requireId(payload.token, 'token')
    const confirmed = payload.confirmed === true
    const allowDuplicateFile = payload.allowDuplicateFile === true
    const importedBy = v.requireString(payload.importedBy, 'importedBy', v.NEW_MEDIA_LIMITS.shortText)
    const ipc = await import('./new-media-import-ipc')
    const entry = ipc.takePendingImport(token)
    if (!entry) throw new Error('导入预览已过期，请重新选择文件')
    try {
      return await (await import('./new-media-report-import')).commitNewMediaImport({
        sourceKind: entry.sourceKind,
        accountId: entry.accountId,
        parsed: entry.parsed,
        importedBy,
        confirmed,
        allowDuplicateFile,
      })
    } finally {
      ipc.clearPendingImport(token)
    }
  })

  handle(NEW_MEDIA_IPC_CHANNELS.LIST_IMPORT_BATCHES, async () => (await import('./new-media-report-import')).listNewMediaImportBatches())

  handle(NEW_MEDIA_IPC_CHANNELS.LIST_IMPORTED_ROWS, async (_: unknown, batchId: unknown) => {
    const { optionalId } = await nmValidation()
    return (await import('./new-media-report-import')).listNewMediaImportedRows(optionalId(batchId, 'batchId'))
  })

  handle(NEW_MEDIA_IPC_CHANNELS.GET_INSIGHT_REPORT, async (_: unknown, periodStart: unknown, periodEnd: unknown) => {
    const v = await nmValidation()
    return (await import('./new-media-insight-report')).getNewMediaInsightReport({
      periodStart: v.requireTimestamp(periodStart, 'periodStart'),
      periodEnd: v.requireTimestamp(periodEnd, 'periodEnd'),
    })
  })
}
