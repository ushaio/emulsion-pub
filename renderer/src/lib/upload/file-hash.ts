/**
 * Calculate SHA-256 hash of a file
 *
 * 两个调用场景对「哈希哪个文件」的口径不同，调用方自行决定传哪个 File：
 * - 自部署上传（UploadQueueContext）：哈希**原始文件**（压缩/处理前），
 *   保证重复检测在多次上传同一原图时结果一致；
 * - MO云 秒传预检（lib/upload/mo-cloud.ts）：哈希**最终上传负载**（压缩/GPS
 *   剥离后的字节），与官网按接收对象字节落库的 CloudImage.sha256 同口径，
 *   秒传才会命中。
 */
export async function calculateFileHash(file: File): Promise<string> {
  const buffer = await file.arrayBuffer()
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer)
  const hashArray = Array.from(new Uint8Array(hashBuffer))
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Calculate hashes for multiple files in parallel
 * Returns a Map of file id to hash
 */
export async function calculateFileHashes(
  files: { id: string; file: File }[]
): Promise<Map<string, string>> {
  const hashMap = new Map<string, string>()
  
  // Process in batches to avoid memory issues with large files
  const BATCH_SIZE = 5
  for (let i = 0; i < files.length; i += BATCH_SIZE) {
    const batch = files.slice(i, i + BATCH_SIZE)
    const results = await Promise.all(
      batch.map(async (item) => {
        const hash = await calculateFileHash(item.file)
        return { id: item.id, hash }
      })
    )
    results.forEach(({ id, hash }) => hashMap.set(id, hash))
  }
  
  return hashMap
}