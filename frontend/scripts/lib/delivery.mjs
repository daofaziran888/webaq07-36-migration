// 新版交付登记的核心逻辑：迁移旧印次、定位源码、补证私有映射、重领公开包。
//
// 约定：
// - 一个印次只对应一条登记记录，印次编号是唯一凭据；
// - 公开文件、私有映射都以原签发回执里的路径和 sha256 为准；
// - 回执里登记过、但迁移时文件缺失的映射记为「待补」，不影响其他位置定位；
// - 补证只接受与原回执哈希一致的映射，杜绝用另一印次的同名脚本冒充；
// - 重领只输出原回执列出的公开文件，绝不带 map、私有回执或组内清单。
import { cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { SourceMap } from 'node:module'
import { basename, dirname, join, relative, resolve } from 'node:path'
import {
  REGISTRY_FILE,
  assertEdition,
  assertScriptPath,
  findEntry,
  listFiles,
  readReceipt,
  readRegistry,
  requireUnique,
  resolveInside,
  sha256,
  verifyFile,
} from './registry.mjs'

export function editionDirectory(registryRoot, edition) {
  assertEdition(edition)
  return join(resolve(registryRoot), 'editions', edition)
}

export function registryFile(registryRoot) {
  return join(resolve(registryRoot), REGISTRY_FILE)
}

export function publicDirectory(registryRoot, edition) {
  return join(editionDirectory(registryRoot, edition), 'public')
}

export function privateDirectory(registryRoot, edition) {
  return join(editionDirectory(registryRoot, edition), 'private')
}

export function supplementsFile(registryRoot, edition) {
  return join(editionDirectory(registryRoot, edition), 'supplements.json')
}

export function receiptFingerprint(receipt) {
  const sorted = (items) => [...items].sort((a, b) => a.path.localeCompare(b.path))
  return sha256(JSON.stringify({
    edition: receipt.edition,
    deployed: sorted(receipt.deployed),
    maps: sorted(receipt.maps),
  }))
}

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'))
}

async function writeJson(file, value) {
  await mkdir(dirname(file), { recursive: true })
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
  await rename(temporary, file)
}

export async function saveRegistry(registryRoot, registry) {
  await writeJson(registryFile(registryRoot), registry)
}

// 取得某个印次的登记记录，并核对登记档案里的回执与登记时保存的回执一致。
export async function loadEdition(registryRoot, edition) {
  assertEdition(edition)
  const registry = await readRegistry(registryFile(registryRoot))
  const entry = requireUnique(registry, edition)
  const root = editionDirectory(registryRoot, edition)
  const receipt = await readReceipt(root)
  if (receiptFingerprint(receipt) !== entry.receiptFingerprint) {
    throw new Error(`印次 ${edition} 的签发回执与交付登记不符，档案可能被改动`)
  }
  return { registry, entry, receipt, root }
}

export async function readSupplements(registryRoot, edition) {
  const file = supplementsFile(registryRoot, edition)
  try {
    const history = await readJson(file)
    return Array.isArray(history) ? history : []
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

async function assertPublicRecord(record) {
  if (record.path.endsWith('.map')) {
    throw new Error(`签发回执把调试文件列进了公开文件：${record.path}`)
  }
  if (basename(record.path) === 'receipt.json') {
    throw new Error(`签发回执把私有回执列进了公开文件：${record.path}`)
  }
  if (record.path.includes('..') || record.path.startsWith('/')) {
    throw new Error(`签发回执里的公开文件路径不安全：${record.path}`)
  }
}

function isMissing(error) {
  return error && error.code === 'ENOENT'
}

async function hashFile(file) {
  try {
    return sha256(await readFile(file))
  } catch (error) {
    if (isMissing(error)) return null
    throw error
  }
}

// 把旧印次的签发目录迁入新版交付登记。
// 只复制原回执列出的公开文件和能核对上的私有映射；公开目录副本里多出来的
// 组内交接清单等文件一律留在旧副本，不进入新登记。
export async function migrateEdition({ sourceDirectory, registryRoot, edition }) {
  const source = resolve(sourceDirectory)
  const root = resolve(registryRoot)
  let receipt
  let receiptDirectory
  for (const candidate of [join(source, 'private'), source]) {
    try {
      receipt = await readReceipt(candidate)
      receiptDirectory = candidate
      break
    } catch (error) {
      if (!isMissing(error)) throw error
    }
  }
  if (!receipt) throw new Error(`旧印次目录里没有可读的签发回执：${source}`)
  if (edition && edition !== receipt.edition) {
    throw new Error(`回执印次 ${receipt.edition} 与指定印次 ${edition} 不一致`)
  }
  const targetEdition = receipt.edition
  assertEdition(targetEdition)

  const registry = await readRegistry(registryFile(root))
  if (findEntry(registry, targetEdition)) {
    throw new Error(`印次 ${targetEdition} 已经迁入交付登记，不能重复迁移`)
  }

  const destination = editionDirectory(root, targetEdition)
  try {
    await readFile(join(destination, 'receipt.json'))
    throw new Error(`交付登记目录里已有印次 ${targetEdition} 的资料，停止迁移`)
  } catch (error) {
    if (!isMissing(error)) throw error
  }

  const publicSource = join(source, 'public')
  const privateSource = join(source, 'private')
  const publicListed = new Map(receipt.deployed.map((record) => [record.path, record]))
  const mapListed = new Map(receipt.maps.map((record) => [record.path, record]))

  // 先完整核对公开文件，再落盘，避免迁入半套资料。
  const publicPayloads = []
  for (const record of receipt.deployed) {
    await assertPublicRecord(record)
    let data
    try {
      data = await readFile(resolveInside(publicSource, record.path))
    } catch (error) {
      if (isMissing(error)) throw new Error(`旧印次公开文件缺失：${record.path}`)
      throw error
    }
    if (sha256(data) !== record.sha256) throw new Error(`旧印次公开文件与签发回执不符：${record.path}`)
    publicPayloads.push({ record, data })
  }

  const mapPayloads = []
  const missingMaps = []
  for (const record of receipt.maps) {
    let data
    try {
      data = await readFile(resolveInside(privateSource, record.path))
    } catch (error) {
      if (isMissing(error)) {
        missingMaps.push(record.path)
        continue
      }
      throw error
    }
    if (sha256(data) !== record.sha256) throw new Error(`旧印次私有映射与签发回执不符：${record.path}`)
    mapPayloads.push({ record, data })
  }

  const skipped = []
  let publicFiles = []
  try {
    publicFiles = await listFiles(publicSource)
  } catch (error) {
    if (!isMissing(error)) throw error
  }
  for (const file of publicFiles) {
    const name = relative(publicSource, file)
    if (!publicListed.has(name)) skipped.push({ path: name, reason: '不在原签发回执的公开文件清单中' })
  }
  let privateFiles = []
  try {
    privateFiles = await listFiles(privateSource)
  } catch (error) {
    if (!isMissing(error)) throw error
  }
  for (const file of privateFiles) {
    const name = relative(privateSource, file)
    if (name === 'receipt.json' || mapListed.has(name)) continue
    skipped.push({ path: `private/${name}`, reason: '不在原签发回执的私有映射清单中' })
  }

  const staging = `${destination}.staging-${process.pid}-${Date.now()}`
  try {
    await mkdir(join(staging, 'public'), { recursive: true })
    await mkdir(join(staging, 'private'), { recursive: true })
    const rawReceipt = await readFile(join(receiptDirectory, 'receipt.json'))
    await writeFile(join(staging, 'receipt.json'), rawReceipt)
    for (const { record, data } of publicPayloads) {
      const target = resolveInside(join(staging, 'public'), record.path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, data)
    }
    for (const { record, data } of mapPayloads) {
      const target = resolveInside(join(staging, 'private'), record.path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, data)
    }
    await writeJson(join(staging, 'supplements.json'), [])
    await writeJson(join(staging, 'migration.json'), {
      edition: targetEdition,
      migratedAt: new Date().toISOString(),
      sourceDirectory: source,
      sourceReceipt: relative(source, join(receiptDirectory, 'receipt.json')),
      publicFiles: receipt.deployed.map((record) => record.path),
      copiedMaps: mapPayloads.map((item) => item.record.path),
      missingMaps,
      skipped,
    })
    await mkdir(dirname(destination), { recursive: true })
    await rename(staging, destination)
  } catch (error) {
    await rm(staging, { recursive: true, force: true })
    throw error
  }

  registry.entries.push({
    edition: targetEdition,
    migratedAt: new Date().toISOString(),
    receiptFingerprint: receiptFingerprint(receipt),
    publicRoot: relative(root, join(destination, 'public')),
    privateRoot: relative(root, join(destination, 'private')),
    missingMaps,
    sourceDirectory: source,
    sourceReceipt: receipt,
  })
  await saveRegistry(root, registry)
  return {
    edition: targetEdition,
    publicFiles: receipt.deployed.length,
    copiedMaps: mapPayloads.length,
    missingMaps,
    skipped,
    registry: root,
  }
}

// 核验一个印次的整套档案：回执未被改动、公开文件都能对上、已有的私有映射也都对得上。
// 补证和重领前都要走这一步，确保「公开产物 + 私有资料」与同一份回执相互对应。
export async function verifyEdition(registryRoot, edition) {
  const { receipt } = await loadEdition(registryRoot, edition)
  const publicRoot = publicDirectory(registryRoot, edition)
  const privateRoot = privateDirectory(registryRoot, edition)
  const missingMaps = []
  const problems = []
  const publicRecords = []
  for (const record of receipt.deployed) {
    await assertPublicRecord(record)
    try {
      const data = await verifyFile(publicRoot, record)
      publicRecords.push({ ...record, verified: true })
      if (record.path.endsWith('.js') && /\/[/#*][#@]?\s*sourceMappingURL\s*=/.test(data.toString('utf8'))) {
        problems.push(`公开脚本包含调试指向：${record.path}`)
      }
    } catch (error) {
      problems.push(error.message)
    }
  }
  for (const record of receipt.maps) {
    try {
      await verifyFile(privateRoot, record)
    } catch (error) {
      if (isMissing(error)) missingMaps.push(record.path)
      else problems.push(error.message)
    }
  }
  if (problems.length) throw new Error(`印次 ${edition} 的交付档案核对失败：${problems.join('；')}`)
  return {
    edition,
    receiptVerified: true,
    publicFiles: publicRecords.length,
    maps: receipt.maps.length,
    missingMaps: [...new Set(missingMaps)].sort(),
    supplements: await readSupplements(registryRoot, edition),
  }
}

// 定位一个坐标。缺映射但回执里登记过时返回待补，而不是笼统的「文件不存在」。
export async function locateCoordinate({ registryRoot, edition, file, line, column }) {
  assertEdition(edition)
  assertScriptPath(file)
  if (!Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(column) || column < 1) {
    throw new Error('行号和列号必须是大于 0 的整数')
  }
  const { receipt } = await loadEdition(registryRoot, edition)
  const deployed = receipt.deployed.find((record) => record.path === file)
  if (!deployed) {
    throw new Error(`印次 ${edition} 的签发回执没有脚本 ${file}`)
  }
  const mapping = receipt.maps.find((record) => record.path === `${file}.map`)
  if (!mapping) {
    throw new Error(`印次 ${edition} 的签发回执没有登记 ${file} 的私有映射`)
  }

  const publicRoot = publicDirectory(registryRoot, edition)
  const privateRoot = privateDirectory(registryRoot, edition)
  const scriptData = await readFile(resolveInside(publicRoot, deployed.path)).catch((error) => {
    if (isMissing(error)) throw new Error(`公开脚本缺失：${deployed.path}`)
    throw error
  })
  if (sha256(scriptData) !== deployed.sha256) {
    throw new Error(`公开脚本与印次 ${edition} 的签发回执不符：${deployed.path}`)
  }

  let mapData
  try {
    mapData = await readFile(resolveInside(privateRoot, mapping.path))
  } catch (error) {
    if (isMissing(error)) {
      return {
        edition,
        file,
        line,
        column,
        status: 'pending',
        state: '归档待补',
        missingMap: mapping.path,
        message: '该坐标的私有映射尚未补证，保留归档待补',
      }
    }
    throw error
  }
  if (sha256(mapData) !== mapping.sha256) {
    throw new Error(`私有映射与印次 ${edition} 的签发回执不符：${mapping.path}`)
  }
  const located = new SourceMap(JSON.parse(mapData.toString('utf8'))).findEntry(line - 1, column - 1)
  if (!located.originalSource) {
    throw new Error('这处位置没有对应源文件')
  }
  return {
    edition,
    file,
    line,
    column,
    requestedLine: line,
    requestedColumn: column,
    status: 'located',
    source: located.originalSource,
    sourceLine: located.originalLine + 1,
    sourceColumn: located.originalColumn + 1,
  }
}

// 补证：只给指定的历史记录补一份原回执登记过、当前缺失的映射。
// 进来的映射必须与原回执里的 sha256 完全一致，因此不可能拿另一印次的同名
// 脚本映射冒充；补证历史只追加，不覆盖。
export async function supplementMapping({ registryRoot, edition, file, mapFile, note = '' }) {
  assertEdition(edition)
  assertScriptPath(file)
  const { receipt, root } = await loadEdition(registryRoot, edition)
  const mapping = receipt.maps.find((record) => record.path === `${file}.map`)
  if (!mapping) {
    throw new Error(`印次 ${edition} 的签发回执没有登记 ${file} 的私有映射，不能补证`)
  }
  // 补证前先核对本印次整套档案，确认公开产物与现有私有资料仍对应同一回执。
  await verifyEdition(registryRoot, edition)
  const data = await readFile(mapFile).catch((error) => {
    if (isMissing(error)) throw new Error(`补证文件不存在：${mapFile}`)
    throw error
  })
  const digest = sha256(data)
  if (digest !== mapping.sha256) {
    throw new Error('补证映射与原签发回执不符，不能补到该历史记录（可能属于另一印次）')
  }

  const registry = await readRegistry(registryFile(registryRoot))
  const entry = requireUnique(registry, edition)
  const target = resolveInside(privateDirectory(registryRoot, edition), mapping.path)
  const existing = await hashFile(target)
  if (existing !== null && existing !== mapping.sha256) {
    throw new Error(`补证位置已有不一致的映射：${mapping.path}`)
  }

  const history = await readSupplements(registryRoot, edition)
  const at = new Date().toISOString()
  const action = existing === mapping.sha256 ? 'verify-existing' : 'supplement'
  const record = {
    action,
    at,
    script: file,
    map: mapping.path,
    sha256: mapping.sha256,
    bytes: data.length,
    note,
  }
  if (existing === null) {
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, data, { flag: 'wx' })
  }
  history.push(record)
  // 追加写历史，不删除任何既有补证记录。
  await writeJson(supplementsFile(registryRoot, edition), history)

  entry.missingMaps = (entry.missingMaps || []).filter((name) => name !== mapping.path)
  entry.lastSupplementedAt = at
  await saveRegistry(registryRoot, registry)

  return { edition, script: file, map: mapping.path, action, sha256: mapping.sha256, history: history.length }
}

function checkHtmlResources(htmlPath, html, deployed) {
  const names = new Set(deployed.map((record) => record.path))
  const base = dirname(htmlPath)
  const references = []
  const pattern = /(?:src|href)\s*=\s*["']([^"']+)["']/gi
  let match
  while ((match = pattern.exec(html))) {
    const reference = match[1].trim()
    if (!reference || reference.startsWith('#')) continue
    if (/^(?:[a-z]+:)?\/\//i.test(reference) || reference.startsWith('data:') || reference.startsWith('mailto:')) continue
    const clean = reference.split('#')[0].split('?')[0]
    if (!clean || clean === '/' || clean === './') continue
    const target = clean.startsWith('/')
      ? clean.replace(/^\//, '')
      : resolve(base, clean).replaceAll('\\', '/')
    if (target.endsWith('.html') || target.endsWith('/')) continue
    references.push(target)
    if (!names.has(target)) throw new Error(`公开包缺少页面资源：${target}`)
  }
  return references
}

// 从新版登记重领旧印次的公开包。只输出原回执列出的文件，
// 输出目录里不会出现调试文件、私有回执或旧副本里的组内清单。
export async function reissuePublicBundle({ registryRoot, edition, outputDirectory }) {
  assertEdition(edition)
  const { receipt } = await loadEdition(registryRoot, edition)
  await verifyEdition(registryRoot, edition)
  const source = publicDirectory(registryRoot, edition)
  const destination = resolve(outputDirectory)

  const payloads = []
  for (const record of receipt.deployed) {
    await assertPublicRecord(record)
    const data = await verifyFile(source, record)
    payloads.push({ record, data })
  }
  if (!payloads.some((item) => item.record.path.endsWith('.html'))) {
    throw new Error('签发回执没有公开页面，无法重领可打开的公开包')
  }

  const staging = `${destination}.staging-${process.pid}-${Date.now()}`
  try {
    await mkdir(staging, { recursive: true })
    for (const { record, data } of payloads) {
      const target = resolveInside(staging, record.path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, data)
    }
    const resources = []
    for (const { record, data } of payloads) {
      if (record.path.endsWith('.html')) {
        resources.push(...checkHtmlResources(record.path, data.toString('utf8'), receipt.deployed))
      }
    }
    const produced = await listFiles(staging)
    for (const file of produced) {
      const name = relative(staging, file)
      if (name.endsWith('.map')) throw new Error(`重领包里混入调试文件：${name}`)
      if (basename(name) === 'receipt.json') throw new Error(`重领包里混入私有回执：${name}`)
      if (!receipt.deployed.some((record) => record.path === name)) {
        throw new Error(`重领包里出现未登记文件：${name}`)
      }
    }
    await mkdir(dirname(destination), { recursive: true })
    try {
      await rename(staging, destination)
    } catch (error) {
      if (error.code === 'EEXIST' || error.code === 'ENOTEMPTY') {
        throw new Error(`重领输出目录已存在：${destination}`)
      }
      throw error
    }
    return {
      edition,
      output: destination,
      files: receipt.deployed.map((record) => record.path),
      resources,
      publicFiles: receipt.deployed.length,
    }
  } catch (error) {
    await rm(staging, { recursive: true, force: true })
    throw error
  }
}

// 备份旧印次的签发目录到新版登记之外，只用于维护端留档；
// 这份备份不会进入公开包，也不会被定位或重领读取。
export async function archiveSourceCopy({ registryRoot, edition, backupDirectory }) {
  assertEdition(edition)
  const { entry } = await loadEdition(registryRoot, edition)
  const source = entry.sourceDirectory
  if (!source) throw new Error(`印次 ${edition} 的登记没有记录原签发目录，无法留档`)
  const destination = resolve(backupDirectory)
  await mkdir(dirname(destination), { recursive: true })
  await cp(source, destination, { recursive: true, errorOnExist: true, force: false })
  return { edition, source, backup: destination }
}
