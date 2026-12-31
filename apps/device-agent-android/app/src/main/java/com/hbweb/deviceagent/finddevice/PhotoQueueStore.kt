package com.hbweb.deviceagent.finddevice

import android.content.Context
import android.util.AtomicFile
import android.util.Log
import com.hbweb.deviceagent.core.PhotoQueue
import com.hbweb.deviceagent.core.QueuedPhoto
import java.io.File
import java.io.FileOutputStream
import java.io.IOException

/**
 * 远程拍照的本机队列：`noBackupFilesDir/photos/{commandId}-{front|back}.jpg` 加一份小清单 `queue.json`
 * （拍照时刻、黑图标记、首次入队时刻）。规则（最多 4 张、24 小时放弃、传完即删）在 core 的 [PhotoQueue]，这里只管文件。
 *
 * 目录在应用私有、不进系统备份（noBackupFilesDir）、不进相册，其他应用读不到。它在「解锁后才可读」的存储里，
 * 所以只在已解锁时用：拍照的前置检查、上传、清空都在解锁之后。
 * 拍照线程和同步线程都会写，所有读写包在一把进程内的锁里；文件先写临时文件再改名，清单用 AtomicFile，进程被结束也不会读到半截。
 */
internal class PhotoQueueStore(context: Context) {
  private val dir = File(context.applicationContext.noBackupFilesDir, DIR_NAME)
  private val manifest = AtomicFile(File(dir, MANIFEST_NAME))

  /** 当前清单（顺带对一次账：清单里有、文件没了的去掉；目录里有、清单里没有的照片文件删掉）。 */
  fun load(): PhotoQueue = synchronized(LOCK) { loadLocked() }

  fun count(): Int = load().size

  /**
   * 拍到的一张入队。超过 4 张时挤掉的最旧那几张连文件一起删。
   * @return 写成功了。写不进去（存储满等）只记日志：这一张就不上传了，指令结果照样按拍到报。
   */
  fun enqueue(photo: QueuedPhoto, jpeg: ByteArray): Boolean = synchronized(LOCK) {
    try {
      if (!dir.isDirectory && !dir.mkdirs()) throw IOException("建不了目录 ${dir.name}")
      // 必须先读清单、再落盘新照片：loadLocked 读清单时会顺带把「目录里有、清单里没有」的照片文件当孤儿删掉。
      // 先写文件再读清单的话，刚写好的这张还没进清单，会被当场删掉，清单里留下一条没有文件的记录，
      // 下一次读清单又把它去掉——结果是每张都「拍到了」却永远传不上去（2026-12-07 联想 HA2PLL59 真机上指令 7、8 都这样丢了）。
      val current = loadLocked()
      val target = File(dir, photo.fileName)
      val temp = File(dir, photo.fileName + TEMP_SUFFIX)
      FileOutputStream(temp).use { output ->
        output.write(jpeg)
        output.fd.sync()
      }
      if (!temp.renameTo(target)) {
        temp.delete()
        throw IOException("改名失败 ${target.name}")
      }
      // 从这里到 saveLocked 之间不能再调 loadLocked（同上）；整段在同一把锁里，别的线程也插不进来。
      val (queue, evicted) = current.added(photo)
      saveLocked(queue)
      for (old in evicted) File(dir, old.fileName).delete()
      true
    } catch (error: IOException) {
      Log.w(TAG, "远程拍照的照片没能存进本机队列", error)
      false
    }
  }

  /** 读一张的字节；文件没了返回 null。 */
  fun read(photo: QueuedPhoto): ByteArray? = synchronized(LOCK) {
    val file = File(dir, photo.fileName)
    try {
      if (file.isFile) file.readBytes() else null
    } catch (error: IOException) {
      null
    }
  }

  /** 传完（或永久失败）：删文件、出清单。 */
  fun remove(photo: QueuedPhoto) {
    synchronized(LOCK) {
      File(dir, photo.fileName).delete()
      saveLocked(loadLocked().removed(photo.commandId, photo.lens))
    }
  }

  /** 入队满 24 小时还没传上去的放弃删除。@return 删了几张。 */
  fun dropExpired(nowMs: Long): Int {
    synchronized(LOCK) {
      val (queue, expired) = loadLocked().withoutExpired(nowMs)
      if (expired.isEmpty()) return 0
      for (photo in expired) File(dir, photo.fileName).delete()
      saveLocked(queue)
      return expired.size
    }
  }

  /**
   * 拍照子开关关掉时：删掉本机所有未传的照片与清单。只删这个目录里逐个列出的普通文件（照片、临时文件、清单），不递归。
   */
  fun clear() {
    synchronized(LOCK) {
      if (!dir.isDirectory) return
      for (file in dir.listFiles().orEmpty()) {
        if (file.isFile && isOurs(file.name)) file.delete()
      }
    }
  }

  private fun loadLocked(): PhotoQueue {
    if (!dir.isDirectory) return PhotoQueue.EMPTY
    val json = try {
      if (manifest.baseFile.exists()) manifest.readFully().toString(Charsets.UTF_8) else null
    } catch (error: IOException) {
      null
    }
    val listed = PhotoQueue.fromJson(json)
    val present = listed.entries.filter { File(dir, it.fileName).isFile }
    val queue = PhotoQueue(present)
    // 清单之外的照片文件（清单读坏了、写清单前进程被结束）和残留的临时文件删掉：没有拍照时刻就没法上传。
    val keep = queue.entries.map { it.fileName }.toSet()
    for (file in dir.listFiles().orEmpty()) {
      if (!file.isFile) continue
      val orphanPhoto = PhotoQueue.parseFileName(file.name) != null && file.name !in keep
      if (orphanPhoto || file.name.endsWith(TEMP_SUFFIX)) file.delete()
    }
    if (present.size != listed.size) saveLocked(queue)
    return queue
  }

  private fun saveLocked(queue: PhotoQueue) {
    if (!dir.isDirectory && !dir.mkdirs()) return
    val stream = try {
      manifest.startWrite()
    } catch (error: IOException) {
      Log.w(TAG, "远程拍照清单写不进去", error)
      return
    }
    try {
      stream.write(queue.toJson().toByteArray(Charsets.UTF_8))
      manifest.finishWrite(stream)
    } catch (error: IOException) {
      manifest.failWrite(stream)
      Log.w(TAG, "远程拍照清单写不进去", error)
    }
  }

  /** 这个目录里管家自己会写的文件名：照片、照片的临时文件、清单（AtomicFile 的 .new / .bak 也算）。 */
  private fun isOurs(name: String): Boolean =
    PhotoQueue.parseFileName(name.removeSuffix(TEMP_SUFFIX)) != null ||
      name == MANIFEST_NAME || name == "$MANIFEST_NAME.new" || name == "$MANIFEST_NAME.bak"

  companion object {
    private const val TAG = "DeviceAgent"
    private const val DIR_NAME = "photos"
    private const val MANIFEST_NAME = "queue.json"
    private const val TEMP_SUFFIX = ".part"
    private val LOCK = Any()
  }
}
