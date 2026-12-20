import { createHash } from 'node:crypto'
import { assertAsset, type AssetRef } from './assets.ts'
import { compose, type StudioTools, type CutPlan } from './studio.ts'
interface Source {
  asset: AssetRef
  channelId: string
  model: string
  taskId: string
  request: object
}
interface Origin {
  channelId: string
  model: string
  taskId: string
  requestDigest: string
  asset: AssetRef
}
interface Manifest {
  output: AssetRef
  ratio: CutPlan['ratio']
  shots: Array<{ source: Origin; duration: number }>
  sound: Origin
}
export interface MediaLineage {
  version: string
  manifest: Manifest
}
function digest(value: object) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
function clean({ filename, size, digest, kind }: AssetRef) {
  return { filename, size, digest, kind }
}
// 仅生成供既有交付记录引用的清单，不写新账本。外部保存的版本号才是复核依据。
export async function composeWithLineage(
  root: string,
  tools: StudioTools,
  plan: CutPlan,
  records: readonly Source[],
  signal?: AbortSignal,
) {
  const { input, sources } = structuredClone({ input: plan, sources: records })

  function origin(ref: AssetRef): Origin {
    const found = sources.filter((s) => s.asset.digest === ref.digest)
    if (found.length !== 1) throw new Error('素材缺少唯一来源')
    const { asset, channelId, model, taskId, request } = found[0]!
    if (
      digest(clean(asset)) !== digest(clean(ref)) ||
      ![channelId, model, taskId].every((v) => typeof v === 'string' && /^[a-zA-Z0-9_./:-]{1,512}$/.test(v))
    )
      throw new Error('来源标识或版本不匹配')
    return { channelId, model, taskId, requestDigest: digest(request), asset: clean(ref) }
  }
  const shots = input.shots.map(({ asset, duration }) => ({ source: origin(asset), duration }))
  const sound = origin(input.sound)
  const render = await compose(root, tools, input, signal)
  const manifest: Manifest = { output: clean(render.asset), ratio: render.ratio, shots, sound }
  const version = digest(manifest)
  const lineage = { version, manifest }
  await verifyLineage(root, lineage, version)
  signal?.throwIfAborted()
  return { lineage, render }
}
export async function verifyLineage(root: string, lineage: MediaLineage, expectedVersion: string) {
  const { version, manifest } = structuredClone(lineage)
  if (
    version !== expectedVersion ||
    digest(manifest) !== version ||
    manifest.output.kind !== 'video' ||
    manifest.sound.asset.kind !== 'audio' ||
    !manifest.shots.length
  )
    throw new Error('成片版本或来源不符')
  await assertAsset(root, manifest.output)
  await assertAsset(root, manifest.sound.asset)
  for (const shot of manifest.shots) {
    if (shot.source.asset.kind === 'audio' || !Number.isInteger(shot.duration) || shot.duration < 1)
      throw new Error('镜头记录无效')
    await assertAsset(root, shot.source.asset)
  }
  return { version, manifest }
}
