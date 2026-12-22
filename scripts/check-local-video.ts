import {
  createLocalVideo,
  type LocalProfile,
  type LocalVideoRequirements,
} from '../packages/core/src/media/comfy.ts'

interface ProbeConfig {
  profile: LocalProfile
  requirements?: LocalVideoRequirements
}

const path = process.argv[2]
if (!path || process.argv.length !== 3) {
  console.error('用法：bun scripts/check-local-video.ts <已审阅的配置 JSON>')
  process.exitCode = 2
} else {
  try {
    const config = (await Bun.file(path).json()) as ProbeConfig
    const result = await createLocalVideo(config.profile).probe(config.requirements)
    console.log(JSON.stringify({ family: config.profile.family, ...result }, null, 2))
    if (result.status !== 'ready') process.exitCode = 1
  } catch {
    console.error('无法读取或验证本地视频配置')
    process.exitCode = 2
  }
}
