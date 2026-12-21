const beforePack = require('./before-pack.cjs')

module.exports = async function beforePackQA(context) {
  // electron-builder 合并继承的数组，空数组无法清除正式包的文件关联。
  const { config, platformSpecificBuildOptions } = context.packager
  config.fileAssociations = []
  platformSpecificBuildOptions.fileAssociations = []
  await beforePack(context)
}
