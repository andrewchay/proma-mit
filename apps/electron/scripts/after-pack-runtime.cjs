/** 在签名和发布之前，运行包内 Electron 和 app.asar 中的代码。 */
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')

module.exports = function afterPackRuntime({ appOutDir, electronPlatformName, packager }) {
  const { productFilename } = packager.appInfo
  const executableName = packager.executableName || packager.config.executableName || productFilename
  const macContents = join(appOutDir, productFilename + '.app', 'Contents')
  const executable = electronPlatformName === 'darwin'
    ? join(macContents, 'MacOS', executableName)
    : join(appOutDir, executableName + (electronPlatformName === 'win32' ? '.exe' : ''))
  const resources = electronPlatformName === 'darwin' ? join(macContents, 'Resources') : join(appOutDir, 'resources')
  const result = spawnSync(executable, [join(resources, 'app.asar', 'dist', 'package-pi-runtime-smoke.cjs')], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
  })
  if (result.error) throw result.error
  if (result.status !== 0 || !result.stdout.includes('GRAVITAS_PACKAGED_PI_OK')) {
    throw new Error(`安装包运行时验收失败（${result.status ?? result.signal}）\n${result.stdout}\n${result.stderr}`)
  }
  console.log(result.stdout.trim())
}
