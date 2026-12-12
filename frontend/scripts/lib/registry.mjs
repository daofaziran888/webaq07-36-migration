// 交付登记的公共读取与校验工具。
// 新版登记同时保存公开文件清单、私有映射清单和历史补证记录，
// 所有定位、重领、补证都以签发回执为唯一凭据，不以文件名或目录名推断印次。
import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'

export const REGISTRY_FILE = 'delivery-registry.json'

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex')
}

export function assertEdition(edition) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(edition)) {
    throw new Error(`无效的印次编号：${edition}`)
  }
}

export function assertScriptPath(file) {
  if (!/^assets\/[A-Za-z0-9_.-]+\.js$/.test(file) || file.includes('..')) {
    throw new Error(`无效的发布脚本路径：${file}`)
  }
}

// 回执里的相对路径只允许落在登记目录内部，拒绝任何越权读取。
export function resolveInside(root, name) {
  if (name.includes('..') || name.startsWith('/') || name.includes(sep + sep)) {
    throw new Error(`登记路径越界：${name}`)
  }
  const target = resolve(root, name)
  if (relative(root, target).startsWith('..')) throw new Error(`登记路径越界：${name}`)
  return target
}

export async function readReceipt(directory) {
  const raw = await readFile(join(directory, 'receipt.json'), 'utf8')
  const receipt = JSON.parse(raw)
  if (!receipt || typeof receipt.edition !== 'string') throw new Error('签发回执缺少印次编号')
  if (!Array.isArray(receipt.deployed) || !Array.isArray(receipt.maps)) {
    throw new Error('签发回执缺少公开文件或私有映射清单')
  }
  assertEdition(receipt.edition)
  return receipt
}

export async function readRegistry(file) {
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return { version: 1, entries: [] }
    throw error
  }
  const registry = JSON.parse(raw)
  if (registry.version !== 1 || !Array.isArray(registry.entries)) {
    throw new Error('交付登记格式无法识别')
  }
  return registry
}

export function findEntry(registry, edition) {
  return registry.entries.find((entry) => entry.edition === edition)
}

// 一个印次在登记里只允许有一条记录，重复迁移直接报错，
// 避免把另一次同名脚本的印次认成旧记录。
export function requireUnique(registry, edition) {
  const matches = registry.entries.filter((entry) => entry.edition === edition)
  if (matches.length === 0) throw new Error(`交付登记里没有印次 ${edition}`)
  if (matches.length > 1) throw new Error(`交付登记里印次 ${edition} 重复，无法判定唯一来源`)
  return matches[0]
}

export async function listFiles(directory) {
  const found = []
  async function walk(current) {
    const entries = await readdir(current, { withFileTypes: true })
    for (const entry of entries) {
      const absolute = join(current, entry.name)
      if (entry.isDirectory()) await walk(absolute)
      else if (entry.isFile()) found.push(absolute)
      else throw new Error(`登记资料仅允许常规文件：${entry.name}`)
    }
  }
  await walk(directory)
  return found.sort()
}

export async function fileRecord(path, name) {
  const data = await readFile(path)
  return { path: name, bytes: (await lstat(path)).size, sha256: sha256(data) }
}

export async function verifyFile(root, record) {
  const data = await readFile(resolveInside(root, record.path))
  if (sha256(data) !== record.sha256) {
    throw new Error(`文件与签发回执不符：${record.path}`)
  }
  return data
}
