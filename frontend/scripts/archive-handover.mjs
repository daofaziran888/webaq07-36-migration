#!/usr/bin/env node
// 旧档交接的命令行入口：准备合成学校示例旧档、按两种方式实际办理并领取作业。
// 它读取 proof-registry 的真实定位结果，把坐标证据交给 archive-workflow 的纯逻辑。
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  addIncident,
  claimWork,
  completeWork,
  createArchiveCase,
  dispatchBoard,
  evidenceFromLocation,
  recordIncidentReport,
  signArchive,
  snapshot,
  submitArchive,
  coordinateOf,
} from '../src/domain/archive-workflow.ts'
import { locateCoordinate } from './lib/delivery.mjs'

const USAGE = `用法：
  node scripts/archive-handover.mjs prepare --case <旧档文件> --id <旧档编号> --edition <印次> --registry <登记根目录> --receipt <原签发回执> --coordinate <assets/脚本.js:行:列> [--coordinate ...]
  node scripts/archive-handover.mjs submit --case <旧档文件> --mode merged|independent [--at 时间]
  node scripts/archive-handover.mjs incident --case <旧档文件> --id <临修单> --coordinate <坐标> --assignee <班组> [--at 时间]
  node scripts/archive-handover.mjs report --case <旧档文件> --incident <临修单> --by <班组> --text <文字> [--at 时间]
  node scripts/archive-handover.mjs sign --case <旧档文件> [--at 时间]
  node scripts/archive-handover.mjs refresh --case <旧档文件> --registry <登记根目录> [--at 时间]
  node scripts/archive-handover.mjs dispatch --case <旧档文件>
  node scripts/archive-handover.mjs claim --case <旧档文件> --work <作业编号> --assignee <班组> [--at 时间]
  node scripts/archive-handover.mjs complete --case <旧档文件> --work <作业编号> [--at 时间]
  node scripts/archive-handover.mjs show --case <旧档文件>

旧档文件保存快照，命令行每次办理后写回。`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    case: { type: 'string' },
    id: { type: 'string' },
    edition: { type: 'string' },
    registry: { type: 'string' },
    receipt: { type: 'string' },
    coordinate: { type: 'string', multiple: true },
    mode: { type: 'string' },
    incident: { type: 'string' },
    assignee: { type: 'string' },
    work: { type: 'string' },
    by: { type: 'string' },
    text: { type: 'string' },
    at: { type: 'string' },
    sessions: { type: 'string' },
    json: { type: 'boolean', default: false },
  },
})

const command = positionals[0]
const caseFile = resolve(values.case || '')

function required(name, value) {
  if (!value) throw new Error(`缺少参数 --${name}\n${USAGE}`)
  return value
}

function revive(raw) {
  return {
    ...raw,
    locations: raw.locations.map((location) => ({ ...location })),
    incidents: raw.incidents || [],
    workOrders: raw.workOrders || [],
    events: raw.events || [],
  }
}

async function loadCase() {
  const raw = JSON.parse(await readFile(caseFile, 'utf8'))
  return revive(raw)
}

// 快照里的 locations 已包含坐标与证据；直接存原结构，命令行每次办理后写回。
async function persist(kase) {
  await mkdir(dirname(caseFile), { recursive: true })
  const payload = {
    id: kase.id,
    edition: kase.edition,
    receiptDigest: kase.receiptDigest,
    mode: kase.mode,
    submittedAt: kase.submittedAt,
    signedAt: kase.signedAt,
    awaitingCompletion: kase.awaitingCompletion,
    locations: kase.locations,
    incidents: kase.incidents,
    workOrders: kase.workOrders,
    events: kase.events,
  }
  await writeFile(caseFile, JSON.stringify(payload, null, 2) + '\n')
}

function parseCoordinate(text) {
  const match = /^(assets\/[A-Za-z0-9_.-]+\.js):(\d+):(\d+)$/.exec(text || '')
  if (!match) throw new Error(`坐标格式应为 assets/脚本.js:行:列，收到 ${text}`)
  return { file: match[1], line: Number(match[2]), column: Number(match[3]) }
}

const clock = () => values.at || new Date().toISOString()

try {
  if (!command || command === 'help') {
    console.log(USAGE)
    process.exit(0)
  }
  if (!values.case) throw new Error(`缺少 --case\n${USAGE}`)

  if (command === 'prepare') {
    // 先取原回执摘要，确认印次一致，再逐个使用原坐标实际定位。
    const receiptRaw = JSON.parse(await readFile(resolve(required('receipt', values.receipt)), 'utf8'))
    const edition = required('edition', values.edition) || receiptRaw.edition
    if (receiptRaw.edition !== edition) throw new Error('原签发回执的印次与旧档印次不一致')
    const coordinates = values.coordinate || []
    if (!coordinates.length) throw new Error('至少给一个故障坐标')
    const kase = createArchiveCase({
      id: required('id', values.id),
      edition,
      receiptDigest: (await import('node:crypto')).createHash('sha256')
        .update(JSON.stringify(receiptRaw)).digest('hex'),
    })
    for (const item of coordinates) {
      const point = parseCoordinate(item)
      const located = await locateCoordinate({
        registryRoot: resolve(required('registry', values.registry)),
        edition,
        ...point,
      })
      evidenceFromLocation(kase, located, clock())
    }
    await persist(kase)
    console.log(JSON.stringify(snapshot(kase), null, 2))
  } else if (command === 'submit') {
    const kase = await loadCase()
    const result = submitArchive(kase, { mode: required('mode', values.mode), now: clock() })
    await persist(kase)
    console.log(JSON.stringify({ ...result, board: dispatchBoard(kase), case: snapshot(kase) }, null, 2))
  } else if (command === 'incident') {
    const kase = await loadCase()
    const incident = addIncident(kase, {
      id: required('id', values.id),
      coordinate: required('coordinate', values.coordinate && values.coordinate[0]),
      assignee: required('assignee', values.assignee),
      now: clock(),
    })
    await persist(kase)
    console.log(JSON.stringify(incident, null, 2))
  } else if (command === 'report') {
    const kase = await loadCase()
    const result = recordIncidentReport(kase, {
      incidentId: required('incident', values.incident),
      by: required('by', values.by),
      text: required('text', values.text),
      now: clock(),
    })
    await persist(kase)
    console.log(JSON.stringify(result, null, 2))
  } else if (command === 'refresh') {
    // 维修补证后，用同一回执和坐标重新定位：已核实的保留原源行，缺件转核实。
    const kase = await loadCase()
    const registryRoot = resolve(required('registry', values.registry))
    for (const location of [...kase.locations]) {
      const located = await locateCoordinate({
        registryRoot,
        edition: location.edition,
        file: location.file,
        line: location.line,
        column: location.column,
      })
      evidenceFromLocation(kase, located, clock())
    }
    await persist(kase)
    console.log(JSON.stringify(snapshot(kase), null, 2))
  } else if (command === 'sign') {
    const kase = await loadCase()
    const result = signArchive(kase, clock())
    await persist(kase)
    console.log(JSON.stringify({ ...result, case: snapshot(kase) }, null, 2))
  } else if (command === 'dispatch') {
    const kase = await loadCase()
    console.log(JSON.stringify(dispatchBoard(kase), null, 2))
  } else if (command === 'claim') {
    const kase = await loadCase()
    const order = claimWork(kase, {
      workOrderId: required('work', values.work),
      assignee: required('assignee', values.assignee),
      now: clock(),
    })
    await persist(kase)
    console.log(JSON.stringify(order, null, 2))
  } else if (command === 'complete') {
    const kase = await loadCase()
    const order = completeWork(kase, required('work', values.work), clock())
    await persist(kase)
    console.log(JSON.stringify(order, null, 2))
  } else if (command === 'show') {
    const kase = await loadCase()
    console.log(JSON.stringify({ ...snapshot(kase), board: dispatchBoard(kase) }, null, 2))
  } else {
    throw new Error(`未知子命令：${command}\n${USAGE}`)
  }
} catch (error) {
  console.error(`失败：${error.message}`)
  process.exit(1)
}
