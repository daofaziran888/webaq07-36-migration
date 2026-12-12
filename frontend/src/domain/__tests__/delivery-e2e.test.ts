// @vitest-environment node
// 端到端验收：用合成学校示例数据准备旧印次，覆盖迁移、补证、重领和两种交接方式。
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { beforeAll, describe, expect, it } from 'vitest'

const run = promisify(execFile)
const frontend = resolve(__dirname, '../../..')
const node = process.execPath

async function cli(script: string, args: string[]): Promise<string> {
  const { stdout } = await run(node, [join(frontend, 'scripts', script), ...args], {
    cwd: frontend,
    maxBuffer: 64 * 1024 * 1024,
  })
  return stdout
}

async function cliJson<T = any>(script: string, args: string[]): Promise<T> {
  return JSON.parse(await cli(script, [...args, '--json']))
}

async function cliFails(script: string, args: string[]): Promise<string> {
  try {
    await cli(script, args)
  } catch (error) {
    return String((error as Error).message)
  }
  throw new Error('命令本应失败却成功了')
}

async function walk(directory: string): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = join(directory, entry.name)
    if (entry.isDirectory()) found.push(...await walk(absolute))
    else found.push(absolute)
  }
  return found.sort()
}

let root = ''
let registry = ''
let origin = ''
let missingMapSource = ''
const edition = 'ED-2023-OLD'
const secondEdition = 'ED-2024-OTHER'
const scriptName = 'assets/report.js'
const missingScript = 'assets/desk.js'
const verifiedCoordinate = 'assets/report.js:1:15'
const pendingCoordinate = 'assets/desk.js:1:6'

function record(name: string, data: Buffer) {
  return { path: name, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') }
}

// 把一份签发改造成另一印次：换印次号、改公开脚本和映射内容，模拟另一次同名脚本。
async function shakeEdition(source: string, target: string, editionName: string) {
  await rm(target, { recursive: true, force: true })
  const { cp } = await import('node:fs/promises')
  await cp(source, target, { recursive: true })
  const receiptPath = join(target, 'private', 'receipt.json')
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'))
  receipt.edition = editionName
  for (const item of receipt.deployed) {
    if (!item.path.endsWith('.js')) continue
    const file = join(target, 'public', item.path)
    const changed = `${await readFile(file, 'utf8')}\n// ${editionName}\n`
    await writeFile(file, changed)
    Object.assign(item, record(item.path, Buffer.from(changed)))
  }
  for (const item of receipt.maps) {
    const file = join(target, 'private', item.path)
    const map = JSON.parse(await readFile(file, 'utf8'))
    map.sources = map.sources.map((entry: string) => `../../${editionName}/${entry.replace(/^\.\//, '')}`)
    const changed = JSON.stringify(map)
    await writeFile(file, changed)
    Object.assign(item, record(item.path, Buffer.from(changed)))
  }
  await writeFile(receiptPath, JSON.stringify(receipt, null, 2) + '\n')
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'exam-archive-'))
  origin = join(root, 'releases', edition)
  const publicAssets = join(origin, 'public', 'assets')
  const privateAssets = join(origin, 'private', 'assets')
  await mkdir(publicAssets, { recursive: true })
  await mkdir(privateAssets, { recursive: true })

  // 合成学校示例：两个入口脚本，一个用于缺件场景，一个用于已核位置。
  const indexHtml = Buffer.from('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>合成学校示例</title>'
    + '<script type="module" crossorigin src="/assets/desk.js"></script></head>'
    + '<body><nav><a href="/report.html">合成学校月报</a></nav><div id="app"></div></body></html>\n')
  const deskJs = Buffer.from('const school = "北岭中学";\nconsole.log(school);\n')
  const reportJs = Buffer.from('export const report = "合成学校月报";\n')
  const mapFor = (file: string, source: string) => Buffer.from(JSON.stringify({
    version: 3,
    file,
    sources: [source],
    sourcesContent: [''],
    names: [],
    mappings: 'AAAA',
  }))
  const deskMap = mapFor('desk.js', 'desk.js')
  const reportMap = mapFor('report.js', 'report.js')

  const publicFiles: [string, Buffer][] = [
    ['index.html', indexHtml],
    ['assets/desk.js', deskJs],
    ['assets/report.js', reportJs],
  ]
  const privateFiles: [string, Buffer][] = [
    ['assets/desk.js.map', deskMap],
    ['assets/report.js.map', reportMap],
  ]
  for (const [name, data] of publicFiles) await writeFile(join(origin, 'public', name), data)
  for (const [name, data] of privateFiles) await writeFile(join(origin, 'private', name), data)
  const receipt = {
    edition,
    deployed: publicFiles.map(([name, data]) => record(name, data)),
    maps: privateFiles.map(([name, data]) => record(name, data)),
  }
  await writeFile(join(origin, 'private', 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n')

  // 旧印次公开目录副本里混入一份普通的组内交接清单（不在回执清单里）。
  await writeFile(join(origin, 'public', 'team-handover.html'), '<p>组内交接清单（合成文字）</p>\n')
  // 对照印次：同脚本名、不同印次。先于抽件生成，保证它自己是一套完整档案。
  await shakeEdition(origin, join(root, 'releases', secondEdition), secondEdition)
  // 旧记录少一份私有映射：把 desk 的映射抽走，留一份可在补证时交回。
  missingMapSource = join(root, 'desk-map-source.json')
  await writeFile(missingMapSource, deskMap)
  await rm(join(origin, 'private', 'assets', 'desk.js.map'))

  registry = join(root, 'registry')
  await cli('proof-registry.mjs', ['migrate', '--source', origin, '--registry', registry])
}, 120000)

async function prepareCase(id: string, withPending = true) {
  const caseFile = join(root, `${id}.json`)
  const args = [
    'prepare', '--case', caseFile, '--id', id, '--edition', edition,
    '--registry', registry, '--receipt', join(registry, 'editions', edition, 'receipt.json'),
    '--coordinate', verifiedCoordinate,
  ]
  if (withPending) args.push('--coordinate', pendingCoordinate)
  await cli('archive-handover.mjs', args)
  return caseFile
}

describe('旧印次迁移到新版交付登记', () => {
  it('迁移保留历史数据，缺件映射记为待补，组内清单被挡在登记之外', async () => {
    const verify = await cliJson('proof-registry.mjs', ['verify', '--edition', edition, '--registry', registry])
    expect(verify.receiptVerified).toBe(true)
    expect(verify.missingMaps).toEqual([`${missingScript}.map`])
    expect(verify.publicFiles).toBe(3)
    expect(verify.supplements).toEqual([])
    const registered = await cliJson('proof-registry.mjs', ['show', '--edition', edition, '--registry', registry])
    expect(registered.deployed.map((item: any) => item.path)).not.toContain('team-handover.html')
  })

  it('已核位置按原回执定位到原源行', async () => {
    const located = await cliJson('proof-registry.mjs', [
      'locate', '--edition', edition, '--registry', registry,
      '--file', scriptName, '--line', '1', '--column', '15',
    ])
    expect(located.status).toBe('located')
    expect(located.source).toBe('report.js')
    expect(located.sourceLine).toBe(1)
  })

  it('缺件位置返回归档待补，而不是文件不存在；其他已核位置照常定位', async () => {
    const pending = await cliJson('proof-registry.mjs', [
      'locate', '--edition', edition, '--registry', registry,
      '--file', missingScript, '--line', '1', '--column', '6',
    ])
    expect(pending.status).toBe('pending')
    expect(pending.state).toBe('归档待补')
    const located = await cliJson('proof-registry.mjs', [
      'locate', '--edition', edition, '--registry', registry,
      '--file', scriptName, '--line', '1', '--column', '15',
    ])
    expect(located.status).toBe('located')
  })

  it('补证只接受原回执的映射，另一印次的同名脚本被拒绝', async () => {
    const message = await cliFails('proof-registry.mjs', [
      'supplement', '--edition', edition, '--registry', registry,
      '--file', missingScript,
      '--map', join(root, 'releases', secondEdition, 'private', 'assets', 'desk.js.map'),
    ])
    expect(message).toMatch(/原签发回执不符/)
  })

  it('补证后同一坐标恢复原源行，补证历史保留', async () => {
    const result = await cliJson('proof-registry.mjs', [
      'supplement', '--edition', edition, '--registry', registry,
      '--file', missingScript, '--map', missingMapSource,
    ])
    expect(result.action).toBe('supplement')
    const located = await cliJson('proof-registry.mjs', [
      'locate', '--edition', edition, '--registry', registry,
      '--file', missingScript, '--line', '1', '--column', '6',
    ])
    expect(located.status).toBe('located')
    expect(located.source).toBe('desk.js')
    const verify = await cliJson('proof-registry.mjs', ['verify', '--edition', edition, '--registry', registry])
    expect(verify.missingMaps).toEqual([])
    expect(verify.supplements.length).toBeGreaterThanOrEqual(1)
  })

  it('另一印次的同名脚本不会给出旧印次结果', async () => {
    const message = await cliFails('proof-registry.mjs', [
      'locate', '--edition', secondEdition, '--registry', registry,
      '--file', missingScript, '--line', '1', '--column', '6',
    ])
    expect(message).toMatch(/没有印次|没有脚本/)
  })
})

describe('重领公开包', () => {
  it('只含原回执列出的公开文件，不含调试文件、私有回执或组内清单', async () => {
    const output = join(root, 'reissue')
    const result = await cliJson('proof-registry.mjs', [
      'reissue', '--edition', edition, '--registry', registry, '--output', output,
    ])
    const names = (await walk(output)).map((file) => file.slice(output.length + 1))
    for (const path of result.files) expect(names).toContain(path)
    expect(names).toHaveLength(result.files.length)
    expect(names.some((name) => name.endsWith('.map'))).toBe(false)
    expect(names.some((name) => name.endsWith('receipt.json'))).toBe(false)
    expect(names.some((name) => name.includes('team-handover'))).toBe(false)
    const html = await readFile(join(output, 'index.html'), 'utf8')
    expect(html).not.toContain('组内交接')
    expect(html).toContain('assets/desk.js')
    expect((await stat(join(output, 'assets', 'desk.js'))).isFile()).toBe(true)
  })

  it('旧副本里的组内清单仍可由维护员查阅', async () => {
    const text = await readFile(join(origin, 'public', 'team-handover.html'), 'utf8')
    expect(text).toContain('组内交接清单')
  })
})

describe('用原回执实际办理旧档交接', () => {
  it('补件前：已核位置有原源行，缺件位置保留待补', async () => {
    // 用未补证的另一印次场景准备，不触碰已补证的主印次。
    const pendingRegistry = join(root, 'registry-before')
    await cli('proof-registry.mjs', ['migrate', '--source', join(root, 'releases', secondEdition), '--registry', pendingRegistry])
    const caseFile = join(root, 'ARCH-BEFORE.json')
    await cli('archive-handover.mjs', [
      'prepare', '--case', caseFile, '--id', 'ARCH-BEFORE', '--edition', secondEdition,
      '--registry', pendingRegistry, '--receipt', join(pendingRegistry, 'editions', secondEdition, 'receipt.json'),
      '--coordinate', 'assets/report.js:1:15',
    ])
    const snapshot = JSON.parse(await cli('archive-handover.mjs', ['show', '--case', caseFile]))
    expect(snapshot.locations[0].status).toBe('located')
    expect(snapshot.locations[0].sourceLine).toBe(1)
    // 已补证的主印次，两个位置都已核实。
    const caseFile2 = await prepareCase('ARCH-E2E-READY')
    const ready = JSON.parse(await cli('archive-handover.mjs', ['show', '--case', caseFile2]))
    expect(ready.locations.map((item: any) => item.status)).toEqual(['located', 'located'])
  })

  it('合并方式：甲临修纳为第一笔正式作业，迟到回报结到正式作业，乙被实际领到', async () => {
    const caseFile = await prepareCase('ARCH-E2E-M')
    await cli('archive-handover.mjs', ['incident', '--case', caseFile, '--id', 'INC-M', '--coordinate', verifiedCoordinate, '--assignee', '临修甲班'])
    const submitted = JSON.parse(await cli('archive-handover.mjs', ['submit', '--case', caseFile, '--mode', 'merged']))
    expect(submitted.signed).toBe(true)
    expect(submitted.adoptedIncidentId).toBe('INC-M')
    const report = JSON.parse(await cli('archive-handover.mjs', ['report', '--case', caseFile, '--incident', 'INC-M', '--by', '临修甲班', '--text', '甲处已开工']))
    expect(report.target).toBe('formal')
    const board = JSON.parse(await cli('archive-handover.mjs', ['dispatch', '--case', caseFile]))
    expect(board.workOrders).toHaveLength(1)
    expect(board.workOrders[0].coordinate).toBe(pendingCoordinate)
    await cliFails('archive-handover.mjs', ['claim', '--case', caseFile, '--work', 'formal-INC-M', '--assignee', '接班维修班'])
    const claimed = JSON.parse(await cli('archive-handover.mjs', ['claim', '--case', caseFile, '--work', board.workOrders[0].id, '--assignee', '接班维修班']))
    expect(claimed.coordinate).toBe(pendingCoordinate)
  })

  it('独立方式：甲保持临修，回报仍归临修，签收后发甲复核与乙维修，乙被实际领到', async () => {
    const caseFile = await prepareCase('ARCH-E2E-I')
    await cli('archive-handover.mjs', ['incident', '--case', caseFile, '--id', 'INC-I', '--coordinate', verifiedCoordinate, '--assignee', '临修甲班'])
    const submitted = JSON.parse(await cli('archive-handover.mjs', ['submit', '--case', caseFile, '--mode', 'independent']))
    expect(submitted.signed).toBe(false)
    const report = JSON.parse(await cli('archive-handover.mjs', ['report', '--case', caseFile, '--incident', 'INC-I', '--by', '临修甲班', '--text', '甲处已开工']))
    expect(report.target).toBe('incident')
    const signed = JSON.parse(await cli('archive-handover.mjs', ['sign', '--case', caseFile]))
    const kinds = signed.workOrders.map((item: any) => `${item.kind}@${item.coordinate}`)
    expect(kinds).toContain(`现场复核@${verifiedCoordinate}`)
    expect(kinds).toContain(`维修@${pendingCoordinate}`)
    const board = JSON.parse(await cli('archive-handover.mjs', ['dispatch', '--case', caseFile]))
    expect(board.workOrders.some((item: any) => item.kind === '维修' && item.coordinate === verifiedCoordinate)).toBe(false)
    const repair = board.workOrders.find((item: any) => item.kind === '维修')
    const claimed = JSON.parse(await cli('archive-handover.mjs', ['claim', '--case', caseFile, '--work', repair.id, '--assignee', '接班维修班']))
    expect(claimed.coordinate).toBe(pendingCoordinate)
  })
})
