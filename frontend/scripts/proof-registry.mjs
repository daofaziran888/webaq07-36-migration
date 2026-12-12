#!/usr/bin/env node
// 旧印次向新版交付登记的迁移、定位、补证与重领入口。
// 用法见 scripts/README.md。所有子命令都以原签发回执为凭据。
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  archiveSourceCopy,
  editionDirectory,
  locateCoordinate,
  migrateEdition,
  publicDirectory,
  reissuePublicBundle,
  supplementMapping,
  verifyEdition,
} from './lib/delivery.mjs'
import { REGISTRY_FILE, readReceipt } from './lib/registry.mjs'

const USAGE = `用法：
  node scripts/proof-registry.mjs migrate --source <旧印次目录> [--registry <登记根目录>] [--edition <印次>]
  node scripts/proof-registry.mjs locate --edition <印次> --file <assets/脚本.js> --line <行> --column <列> [--registry <登记根目录>]
  node scripts/proof-registry.mjs supplement --edition <印次> --file <assets/脚本.js> --map <映射文件> [--note 说明] [--registry <登记根目录>]
  node scripts/proof-registry.mjs reissue --edition <印次> --output <输出目录> [--registry <登记根目录>]
  node scripts/proof-registry.mjs verify --edition <印次> [--registry <登记根目录>]
  node scripts/proof-registry.mjs archive-source --edition <印次> --output <备份目录> [--registry <登记根目录>]
  node scripts/proof-registry.mjs show --edition <印次> [--registry <登记根目录>]
  node scripts/proof-registry.mjs list [--registry <登记根目录>]
  node scripts/proof-registry.mjs publish --edition <印次> [--output <签发目录>] [--registry <登记根目录>]

默认登记根目录为 proof-registry。`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    source: { type: 'string' },
    registry: { type: 'string' },
    edition: { type: 'string' },
    file: { type: 'string' },
    line: { type: 'string' },
    column: { type: 'string' },
    map: { type: 'string' },
    output: { type: 'string' },
    note: { type: 'string' },
    json: { type: 'boolean', default: false },
  },
})

const command = positionals[0]
const registryRoot = resolve(values.registry || 'proof-registry')

function required(name, value) {
  if (!value) throw new Error(`缺少参数 --${name}\n${USAGE}`)
  return value
}

function emit(payload) {
  if (values.json) {
    console.log(JSON.stringify(payload, null, 2))
    return
  }
  if (payload.status === 'pending') {
    console.log(`归档待补：${payload.edition} ${payload.file} ${payload.line}:${payload.column}（${payload.missingMap}）`)
    return
  }
  if (payload.status === 'located') {
    console.log(`${payload.source}:${payload.sourceLine}:${payload.sourceColumn}`)
    return
  }
  if (payload.receiptVerified) {
    console.log(`印次 ${payload.edition} 档案核对通过：公开 ${payload.publicFiles} 个，映射 ${payload.maps} 份，待补 ${payload.missingMaps.length} 份`)
    return
  }
  if (payload.files) {
    console.log(`已重领 ${payload.edition} 的公开包：${payload.output}（${payload.files.length} 个文件）`)
    return
  }
  console.log(JSON.stringify(payload, null, 2))
}

try {
  if (!command || command === 'help' || command === '--help') {
    console.log(USAGE)
    process.exit(0)
  }

  if (command === 'migrate') {
    const result = await migrateEdition({
      sourceDirectory: required('source', values.source),
      registryRoot,
      edition: values.edition,
    })
    emit(result)
  } else if (command === 'locate') {
    const result = await locateCoordinate({
      registryRoot,
      edition: required('edition', values.edition),
      file: required('file', values.file),
      line: Number(required('line', values.line)),
      column: Number(required('column', values.column)),
    })
    emit(result)
  } else if (command === 'supplement') {
    const result = await supplementMapping({
      registryRoot,
      edition: required('edition', values.edition),
      file: required('file', values.file),
      mapFile: resolve(required('map', values.map)),
      note: values.note || '',
    })
    emit(result)
  } else if (command === 'reissue') {
    const result = await reissuePublicBundle({
      registryRoot,
      edition: required('edition', values.edition),
      outputDirectory: required('output', values.output),
    })
    emit(result)
  } else if (command === 'archive-source') {
    const result = await archiveSourceCopy({
      registryRoot,
      edition: required('edition', values.edition),
      backupDirectory: required('output', values.output),
    })
    emit(result)
  } else if (command === 'verify') {
    const result = await verifyEdition(registryRoot, required('edition', values.edition))
    emit(result)
  } else if (command === 'show') {
    const edition = required('edition', values.edition)
    const root = editionDirectory(registryRoot, edition)
    const receipt = await readReceipt(root)
    const registry = JSON.parse(await readFile(join(registryRoot, REGISTRY_FILE), 'utf8'))
    const entry = registry.entries.find((item) => item.edition === edition)
    let supplements = []
    try {
      supplements = JSON.parse(await readFile(join(root, 'supplements.json'), 'utf8'))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    emit({
      edition,
      registryRoot,
      publicDirectory: publicDirectory(registryRoot, edition),
      deployed: receipt.deployed,
      maps: receipt.maps,
      missingMaps: entry?.missingMaps ?? [],
      supplements,
    })
  } else if (command === 'list') {
    const registry = JSON.parse(await readFile(join(registryRoot, REGISTRY_FILE), 'utf8'))
    emit({ registryRoot, editions: registry.entries.map((entry) => entry.edition) })
  } else if (command === 'publish') {
    // 新印次先按原流程签发，再签入新版登记；已签发目录不会被覆盖。
    const edition = required('edition', values.edition)
    const output = values.output || join('proof-releases', edition)
    const { execFileSync } = await import('node:child_process')
    execFileSync(process.execPath, ['scripts/publish-proof.mjs', edition, output], { stdio: 'inherit' })
    const result = await migrateEdition({
      sourceDirectory: join(resolve(output), edition),
      registryRoot,
      edition,
    })
    emit(result)
  } else {
    throw new Error(`未知子命令：${command}\n${USAGE}`)
  }
} catch (error) {
  console.error(`失败：${error.message}`)
  process.exit(1)
}
