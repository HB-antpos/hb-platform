package com.hbweb.deviceagent

import android.annotation.SuppressLint
import android.content.Context
import android.content.SharedPreferences
import android.os.UserManager
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.hbweb.deviceagent.core.CashierLink
import com.hbweb.deviceagent.core.CommandJournal
import com.hbweb.deviceagent.core.CrashLoopGuard
import com.hbweb.deviceagent.core.DownloadSource
import com.hbweb.deviceagent.core.EnrollmentParams
import com.hbweb.deviceagent.core.EnrollmentResult
import com.hbweb.deviceagent.core.InstallLedger
import com.hbweb.deviceagent.core.KioskRuntime
import com.hbweb.deviceagent.core.LostRuntime
import com.hbweb.deviceagent.core.PhotoCaptureRecord
import com.hbweb.deviceagent.core.RingRuntime
import com.hbweb.deviceagent.core.UnlockChallenge
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * 用系统密钥库里的密钥加密本机凭据。密钥不可导出，所以即使有人拿到应用的数据文件，
 * 也没法在别的设备上冒充这台平板。
 */
internal object CredentialVault {
  private const val KEYSTORE = "AndroidKeyStore"
  private const val ALIAS = "device-agent-credential"
  private const val IV_BYTES = 12
  private const val TAG_BITS = 128

  private fun key(): SecretKey {
    val keyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
    (keyStore.getKey(ALIAS, null) as? SecretKey)?.let { return it }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
    generator.init(
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build(),
    )
    return generator.generateKey()
  }

  fun seal(plain: String): String {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key())
    val sealed = cipher.iv + cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
    return Base64.encodeToString(sealed, Base64.NO_WRAP)
  }

  /** 解不开（密钥丢了、数据被改）返回 null，调用方按「没有凭据」处理。 */
  fun open(sealed: String): String? = try {
    val bytes = Base64.decode(sealed, Base64.NO_WRAP)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, bytes, 0, IV_BYTES))
    String(cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES), Charsets.UTF_8)
  } catch (error: GeneralSecurityException) {
    null
  } catch (error: IllegalArgumentException) {
    null
  }
}

/**
 * 管家的本机状态。写入一律同步落盘（commit 而不是 apply）：进程随时可能被系统结束，
 * 例如管家升级自己时，「已提交安装」这一笔必须先写到磁盘上。所有读写都在后台线程或一次性的界面操作里。
 *
 * 状态放在「开机即可读」的存储里：平板重启后还没解锁时管家也要能读到凭据和重置令牌，
 * 否则店员忘了密码又重启过的平板就救不回来。敏感项（凭据、令牌）仍然用系统密钥库里的密钥加密。
 */
@SuppressLint("ApplySharedPref")
internal class AgentStore(context: Context) {
  private val prefs = openPrefs(context.applicationContext)

  /** 总部接口地址。正式包固定不变；调试包可以被开通参数改到本机模拟服务。 */
  val serverBaseUrl: String
    get() {
      val override = if (BuildConfig.ALLOW_SERVER_OVERRIDE) prefs.getString(KEY_SERVER_OVERRIDE, null) else null
      return override ?: BuildConfig.SERVER_BASE_URL
    }

  val deviceId: String? get() = prefs.getString(KEY_DEVICE_ID, null)

  /** 屏幕上显示的门店号。登记时写入，之后每次取到新策略照总部的更新（总部「改门店」后跟着变）。只用于显示。 */
  val storeCode: String? get() = prefs.getString(KEY_STORE_CODE, null)

  /** 屏幕上显示的门店名称，随策略来。没取到过策略、总部是旧版或查不到这家店时是 null，只显示门店号。 */
  val storeName: String? get() = prefs.getString(KEY_STORE_NAME, null)

  /**
   * 照总部刚下发的门店更新显示；没带门店号（旧版主后台）或都没变时不写。
   * 号和名称一起换：换了门店却没带名称时，旧名称必须清掉，不能拿上一家店的名字配这一家的号。
   */
  fun followStore(codeFromPolicy: String?, nameFromPolicy: String?) {
    if (codeFromPolicy == null || (codeFromPolicy == storeCode && nameFromPolicy == storeName)) return
    prefs.edit().putString(KEY_STORE_CODE, codeFromPolicy).putString(KEY_STORE_NAME, nameFromPolicy).commit()
  }

  val deviceKey: String? get() = prefs.getString(KEY_DEVICE_KEY, null)?.let(CredentialVault::open)
  val isEnrolled: Boolean get() = deviceId != null && deviceKey != null

  /** 还没用掉的开通参数。令牌是一次性的，登记成功后立刻清掉。 */
  val pendingEnrollment: EnrollmentParams?
    get() {
      val token = prefs.getString(KEY_PENDING_TOKEN, null)?.let(CredentialVault::open) ?: return null
      return EnrollmentParams(token, prefs.getString(KEY_PENDING_STORE, null), null)
    }

  fun rememberEnrollmentParams(params: EnrollmentParams) {
    val editor = prefs.edit()
      .putString(KEY_PENDING_TOKEN, CredentialVault.seal(params.token))
      .putString(KEY_PENDING_STORE, params.storeCode)
    val server = params.serverBaseUrl
    if (BuildConfig.ALLOW_SERVER_OVERRIDE && server != null && DownloadSource.originOf(server) != null) {
      editor.putString(KEY_SERVER_OVERRIDE, server)
    }
    editor.commit()
  }

  fun saveEnrollment(result: EnrollmentResult, params: EnrollmentParams) {
    prefs.edit()
      .putString(KEY_DEVICE_ID, result.deviceId)
      .putString(KEY_DEVICE_KEY, CredentialVault.seal(result.deviceKey))
      .putString(KEY_STORE_CODE, result.storeCode ?: params.storeCode)
      // 名称随后的第一份策略会带来；以前登记过别的门店时，先把旧名称清掉。
      .remove(KEY_STORE_NAME)
      .remove(KEY_PENDING_TOKEN)
      .remove(KEY_PENDING_STORE)
      .commit()
  }

  /** 最近一份通过解析的策略正文；取不到新策略时照它维持基线。 */
  var policyJson: String?
    get() = prefs.getString(KEY_POLICY, null)
    set(value) {
      prefs.edit().putString(KEY_POLICY, value).commit()
    }

  var appliedPolicyVersion: Long?
    get() = prefs.getLong(KEY_APPLIED_VERSION, -1).takeIf { it >= 0 }
    set(value) {
      prefs.edit().putLong(KEY_APPLIED_VERSION, value ?: -1).commit()
    }

  var ledger: InstallLedger
    get() = InstallLedger.fromJson(prefs.getString(KEY_LEDGER, null))
    set(value) {
      prefs.edit().putString(KEY_LEDGER, value.toJson()).commit()
    }

  /** 管家自己加过的限制。只撤销这里记着的，不动别人（或系统）设的。 */
  var appliedRestrictions: Set<String>
    get() = prefs.getStringSet(KEY_RESTRICTIONS, emptySet())!!.toSet()
    set(value) {
      prefs.edit().putStringSet(KEY_RESTRICTIONS, value).commit()
    }

  /** 管家关过锁屏。只有它为 true 时，策略关掉这一项才去恢复锁屏，不动别人设的。 */
  var keyguardDisabledByAgent: Boolean
    get() = prefs.getBoolean(KEY_KEYGUARD_DISABLED, false)
    set(value) {
      prefs.edit().putBoolean(KEY_KEYGUARD_DISABLED, value).commit()
    }

  /**
   * 管家第一次改「插电常亮」之前这项系统设置的原值；没改过为 null。
   * 策略关掉这一项时还原成它，而不是一律改成「不常亮」。
   */
  var stayOnOriginal: Int?
    get() = prefs.getInt(KEY_STAY_ON_ORIGINAL, -1).takeIf { it >= 0 }
    set(value) {
      prefs.edit().putInt(KEY_STAY_ON_ORIGINAL, value ?: -1).commit()
    }

  /** 查找设备打开时系统定位是关着的、由管家打开的。只有它为 true 时，查找设备关掉才把定位关回去。 */
  var locationEnabledByAgent: Boolean
    get() = prefs.getBoolean(KEY_LOCATION_ENABLED_BY_AGENT, false)
    set(value) {
      prefs.edit().putBoolean(KEY_LOCATION_ENABLED_BY_AGENT, value).commit()
    }

  /**
   * no_config_location 是查找设备加的（不在 [appliedRestrictions] 里，那份只记策略 restrictions 的）。
   * 只有它为 true 时，查找设备关掉才撤销这条限制，不动别人设的。
   */
  var locationRestrictedByAgent: Boolean
    get() = prefs.getBoolean(KEY_LOCATION_RESTRICTED_BY_AGENT, false)
    set(value) {
      prefs.edit().putBoolean(KEY_LOCATION_RESTRICTED_BY_AGENT, value).commit()
    }

  /**
   * 远程拍照的「相机访问开关锁」（DISALLOW_CAMERA_TOGGLE）是管家加的。和 [locationRestrictedByAgent] 一样不进
   * [appliedRestrictions]；只有它为 true 时，拍照关掉才撤销这条限制，不动别人设的。
   */
  var cameraToggleRestrictedByAgent: Boolean
    get() = prefs.getBoolean(KEY_CAMERA_TOGGLE_RESTRICTED_BY_AGENT, false)
    set(value) {
      prefs.edit().putBoolean(KEY_CAMERA_TOGGLE_RESTRICTED_BY_AGENT, value).commit()
    }

  /** 最近一次真正开始拍的远程拍照；从没拍过为 null。状态页和心跳 `camera.lastCapture` 都读它。 */
  var photoLastCapture: PhotoCaptureRecord?
    get() = PhotoCaptureRecord.fromJson(prefs.getString(KEY_PHOTO_LAST_CAPTURE, null))
    set(value) {
      val editor = prefs.edit()
      if (value == null) editor.remove(KEY_PHOTO_LAST_CAPTURE) else editor.putString(KEY_PHOTO_LAST_CAPTURE, value.toJson().toString())
      editor.commit()
    }

  /** 最近一次响铃，以及响铃结束时要还原的音量与静音状态。 */
  var ringRuntime: RingRuntime
    get() = RingRuntime.fromJson(prefs.getString(KEY_RING, null))
    set(value) {
      prefs.edit().putString(KEY_RING, value.toJson()).commit()
    }

  /** 本机收银 App 报上来的门店号与设备号；没报过为 null。三项一次写入，不会读到半截。 */
  var cashierLink: CashierLink?
    get() {
      val store = prefs.getString(KEY_CASHIER_STORE, null) ?: return null
      val device = prefs.getString(KEY_CASHIER_DEVICE, null) ?: return null
      return CashierLink(store, device, prefs.getLong(KEY_CASHIER_REPORTED_AT, 0))
    }
    set(value) {
      val editor = prefs.edit()
      if (value == null) {
        editor.remove(KEY_CASHIER_STORE).remove(KEY_CASHIER_DEVICE).remove(KEY_CASHIER_REPORTED_AT)
      } else {
        editor
          .putString(KEY_CASHIER_STORE, value.storeCode)
          .putString(KEY_CASHIER_DEVICE, value.deviceCode)
          .putLong(KEY_CASHIER_REPORTED_AT, value.reportedAtMs)
      }
      editor.commit()
    }

  /** 远程重置锁屏密码用的令牌。只存在本机，不上传；解不开按没有处理。 */
  var resetToken: ByteArray?
    get() = prefs.getString(KEY_RESET_TOKEN, null)?.let(CredentialVault::open)?.let { encoded ->
      try {
        Base64.decode(encoded, Base64.NO_WRAP)
      } catch (error: IllegalArgumentException) {
        null
      }
    }
    set(value) {
      val editor = prefs.edit()
      if (value == null) editor.remove(KEY_RESET_TOKEN)
      else editor.putString(KEY_RESET_TOKEN, CredentialVault.seal(Base64.encodeToString(value, Base64.NO_WRAP)))
      editor.commit()
    }

  /** 总部指令的本机流水。 */
  var commandJournal: CommandJournal
    get() = CommandJournal.fromJson(prefs.getString(KEY_COMMANDS, null))
    set(value) {
      prefs.edit().putString(KEY_COMMANDS, value.toJson()).commit()
    }

  /** 锁机在本机的运行状态：退出时要撤销什么、维护模式到几点、为什么变成现在这样。 */
  var kioskRuntime: KioskRuntime
    get() = KioskRuntime.fromJson(prefs.getString(KEY_KIOSK, null))
    set(value) {
      prefs.edit().putString(KEY_KIOSK, value.toJson()).commit()
    }

  /** 丢失模式在本机的状态（没有 PIN）。改它一律走 [updateLostRuntime]。 */
  val lostRuntime: LostRuntime get() = LostRuntime.fromJson(prefs.getString(KEY_LOST, null))

  /**
   * 读—改—写一步完成：同步线程（进入、解除）和定位服务的线程（主后台说案件已结，停定位）都会改，
   * 各写各的会互相盖掉。没变就不写。
   */
  fun updateLostRuntime(transform: (LostRuntime) -> LostRuntime): LostRuntime = synchronized(lostLock) {
    val current = lostRuntime
    val next = transform(current)
    if (next != current) prefs.edit().putString(KEY_LOST, next.toJson()).commit()
    next
  }

  /** 桌面页「管理员解锁」的口令与错误计数。 */
  var unlockChallenge: UnlockChallenge
    get() = UnlockChallenge.fromJson(prefs.getString(KEY_UNLOCK_CHALLENGE, null))
    set(value) {
      prefs.edit().putString(KEY_UNLOCK_CHALLENGE, value.toJson()).commit()
    }

  /** 锁机期间管家进程最近几次崩溃的时刻，给崩溃自救判断用。 */
  var crashHistory: List<Long>
    get() = CrashLoopGuard.fromJson(prefs.getString(KEY_CRASH_HISTORY, null))
    set(value) {
      prefs.edit().putString(KEY_CRASH_HISTORY, CrashLoopGuard.toJson(value)).commit()
    }

  /** 连续几轮取策略被总部以「凭据无效」拒绝；任何一次取成功就清零。 */
  var unauthorizedStreak: Int
    get() = prefs.getInt(KEY_UNAUTHORIZED_STREAK, 0)
    set(value) {
      prefs.edit().putInt(KEY_UNAUTHORIZED_STREAK, value).commit()
    }

  /** 只有调试包认：让桌面页一启动就崩，验证崩溃自救（真机验证清单第 3 项）。 */
  var kioskCrashTest: Boolean
    get() = BuildConfig.DEBUG && prefs.getBoolean(KEY_KIOSK_CRASH_TEST, false)
    set(value) {
      prefs.edit().putBoolean(KEY_KIOSK_CRASH_TEST, value).commit()
    }

  /** 只有调试包认：桌面页下一次回到前台时崩一次，验证崩溃一次之后自动锁回（真机验证清单第 3 项）。 */
  fun armKioskCrashOnce(value: Boolean) {
    prefs.edit().putBoolean(KEY_KIOSK_CRASH_ONCE, value).commit()
  }

  /** 取走「崩一次」开关：开着就先关掉再返回 true，保证只崩一次。 */
  fun takeKioskCrashOnce(): Boolean {
    if (!BuildConfig.DEBUG || !prefs.getBoolean(KEY_KIOSK_CRASH_ONCE, false)) return false
    prefs.edit().putBoolean(KEY_KIOSK_CRASH_ONCE, false).commit()
    return true
  }

  /** 上次真正联系上总部（取到策略）的时刻；0 = 从没联系上。[lastSyncAtMs] 是跑完一轮的时刻，断网时也在更新，不能拿来给店里看。 */
  var lastContactAtMs: Long
    get() = prefs.getLong(KEY_LAST_CONTACT_AT, 0)
    set(value) {
      prefs.edit().putLong(KEY_LAST_CONTACT_AT, value).commit()
    }

  /**
   * 远程协助一键配置临时放行系统设置到这个时刻（Unix 毫秒），0 = 没在配置。
   * 存起来而不是只放内存：配置中途跑一轮同步（重写锁定名单）时不能把正开着的设置页踢掉。
   */
  var remoteSetupUntilMs: Long
    get() = prefs.getLong(KEY_REMOTE_SETUP_UNTIL, 0)
    set(value) {
      prefs.edit().putLong(KEY_REMOTE_SETUP_UNTIL, value).commit()
    }

  val lastSyncAtMs: Long get() = prefs.getLong(KEY_LAST_SYNC_AT, 0)
  val lastSyncSummary: String? get() = prefs.getString(KEY_LAST_SYNC_SUMMARY, null)

  fun recordSync(atMs: Long, summary: String) {
    prefs.edit().putLong(KEY_LAST_SYNC_AT, atMs).putString(KEY_LAST_SYNC_SUMMARY, summary).commit()
  }

  private companion object {
    const val PREFS_NAME = "agent"
    private val migrationLock = Any()
    private val lostLock = Any()

    /**
     * 0.1.x 把状态放在解锁后才可读的存储里，这里搬到开机即可读的位置（搬过之后旧文件不存在，再调用什么都不做）。
     * 只有解锁后才搬得动；升级后一直没解锁过的平板，这段时间读到的是空状态，同步按「还没登记」处理。
     */
    fun openPrefs(app: Context): SharedPreferences {
      val deviceProtected = app.createDeviceProtectedStorageContext()
      if (app.getSystemService(UserManager::class.java).isUserUnlocked) {
        synchronized(migrationLock) { deviceProtected.moveSharedPreferencesFrom(app, PREFS_NAME) }
      }
      return deviceProtected.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }

    const val KEY_RESET_TOKEN = "resetToken"
    const val KEY_COMMANDS = "commands"
    const val KEY_SERVER_OVERRIDE = "serverOverride"
    const val KEY_DEVICE_ID = "deviceId"
    const val KEY_DEVICE_KEY = "deviceKey"
    const val KEY_STORE_CODE = "storeCode"
    const val KEY_STORE_NAME = "storeName"
    const val KEY_PENDING_TOKEN = "pendingToken"
    const val KEY_PENDING_STORE = "pendingStore"
    const val KEY_POLICY = "policy"
    const val KEY_APPLIED_VERSION = "appliedPolicyVersion"
    const val KEY_LEDGER = "ledger"
    const val KEY_RESTRICTIONS = "restrictions"
    const val KEY_KEYGUARD_DISABLED = "keyguardDisabledByAgent"
    const val KEY_STAY_ON_ORIGINAL = "stayOnOriginal"
    const val KEY_CASHIER_STORE = "cashierStoreCode"
    const val KEY_CASHIER_DEVICE = "cashierDeviceCode"
    const val KEY_CASHIER_REPORTED_AT = "cashierReportedAt"
    const val KEY_LAST_SYNC_AT = "lastSyncAt"
    const val KEY_LAST_CONTACT_AT = "lastContactAt"
    const val KEY_REMOTE_SETUP_UNTIL = "remoteSetupUntil"
    const val KEY_KIOSK = "kiosk"
    const val KEY_LOST = "lostMode"
    const val KEY_UNLOCK_CHALLENGE = "kioskUnlockChallenge"
    const val KEY_CRASH_HISTORY = "kioskCrashHistory"
    const val KEY_UNAUTHORIZED_STREAK = "unauthorizedStreak"
    const val KEY_KIOSK_CRASH_TEST = "kioskCrashTest"
    const val KEY_KIOSK_CRASH_ONCE = "kioskCrashOnce"
    const val KEY_LAST_SYNC_SUMMARY = "lastSyncSummary"
    const val KEY_LOCATION_ENABLED_BY_AGENT = "locationEnabledByAgent"
    const val KEY_LOCATION_RESTRICTED_BY_AGENT = "locationRestrictedByAgent"
    const val KEY_RING = "findDeviceRing"
    const val KEY_CAMERA_TOGGLE_RESTRICTED_BY_AGENT = "cameraToggleRestrictedByAgent"
    const val KEY_PHOTO_LAST_CAPTURE = "photoLastCapture"
  }
}
