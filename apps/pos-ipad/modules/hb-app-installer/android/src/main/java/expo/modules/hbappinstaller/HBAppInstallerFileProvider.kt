package expo.modules.hbappinstaller

import androidx.core.content.FileProvider

/** 独立子类：清单里与远程协助（HBRemoteAssistFileProvider）等其他模块的 FileProvider 互不合并。 */
class HBAppInstallerFileProvider : FileProvider()
