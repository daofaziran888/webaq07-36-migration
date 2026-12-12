// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  addIncident,
  claimWork,
  completeWork,
  createArchiveCase,
  dispatchBoard,
  evidenceFromLocation,
  recordIncidentReport,
  signArchive,
  submitArchive,
} from '../archive-workflow'

const digest = (text: string) => createHash('sha256').update(text).digest('hex')

function verifySecond(kase: ReturnType<typeof createArchiveCase>) {
  evidenceFromLocation(kase, {
    edition: 'ED-2024',
    file: 'assets/report-old.js',
    line: 1,
    column: 20,
    status: 'located',
    source: '../../bulletin.js',
    sourceLine: 7,
    sourceColumn: 2,
  })
}

function verifiedCase(withSecond = false) {
  const kase = createArchiveCase({ id: 'ARCH-T', edition: 'ED-2024', receiptDigest: 'receipt-1' })
  evidenceFromLocation(kase, {
    edition: 'ED-2024',
    file: 'assets/app-old.js',
    line: 3,
    column: 8,
    status: 'located',
    source: '../../src/main.ts',
    sourceLine: 12,
    sourceColumn: 4,
  })
  evidenceFromLocation(kase, {
    edition: 'ED-2024',
    file: 'assets/report-old.js',
    line: 1,
    column: 20,
    status: 'pending',
    message: '私有映射缺失，保留归档待补',
  })
  if (withSecond) verifySecond(kase)
  return kase
}

describe('旧档坐标证据', () => {
  it('保留原源行，并把缺件位置记为归档待补', () => {
    const kase = verifiedCase()
    const a = kase.locations.find((item) => item.file === 'assets/app-old.js')!
    expect(a.status).toBe('located')
    expect(a.sourceLine).toBe(12)
    expect(a.source).toBe('../../src/main.ts')
    const b = kase.locations.find((item) => item.file === 'assets/report-old.js')!
    expect(b.status).toBe('pending')
    expect(b.note).toContain('归档待补')
  })

  it('补证后同一坐标转为已核实，保留原源行', () => {
    const kase = verifiedCase()
    evidenceFromLocation(kase, {
      edition: 'ED-2024',
      file: 'assets/report-old.js',
      line: 1,
      column: 20,
      status: 'located',
      source: '../../bulletin.js',
      sourceLine: 7,
      sourceColumn: 2,
    })
    const b = kase.locations.find((item) => item.file === 'assets/report-old.js')!
    expect(b.status).toBe('located')
    expect(b.sourceLine).toBe(7)
  })

  it('另一印次的同名脚本不能记到本旧档', () => {
    const kase = verifiedCase()
    expect(() => evidenceFromLocation(kase, {
      edition: 'ED-2025',
      file: 'assets/app-old.js',
      line: 3,
      column: 8,
      status: 'located',
      source: '../../src/main.ts',
      sourceLine: 12,
    })).toThrow(/印次/)
    expect(() => evidenceFromLocation(kase, {
      edition: 'ED-2025',
      file: 'assets/app-other.js',
      line: 1,
      column: 1,
      status: 'pending',
    })).toThrow(/印次/)
  })
})

describe('合并方式：临修纳为旧档第一笔正式作业', () => {
  it('提交即签收，甲处不再重复派维修，乙处仍待领', () => {
    const kase = verifiedCase(true)
    addIncident(kase, { id: 'INC-A', coordinate: 'assets/app-old.js:3:8', assignee: '临修甲班' })
    const result = submitArchive(kase, { mode: 'merged' })
    expect(result.signed).toBe(true)
    expect(result.adoptedIncidentId).toBe('INC-A')
    expect(kase.incidents[0].status).toBe('转正')
    const board = dispatchBoard(kase)
    expect(board.workOrders).toHaveLength(1)
    expect(board.workOrders[0].coordinate).toBe('assets/report-old.js:1:20')
    expect(() => claimWork(kase, { workOrderId: 'formal-INC-A', assignee: '接班维修班' })).toThrow()
  })

  it('已开工的甲不能重复派作维修', () => {
    const kase = verifiedCase()
    addIncident(kase, { id: 'INC-A', coordinate: 'assets/app-old.js:3:8', assignee: '临修甲班' })
    submitArchive(kase, { mode: 'merged' })
    expect(() => addIncident(kase, { id: 'INC-A2', coordinate: 'assets/app-old.js:3:8', assignee: '另一班' })).toThrow()
  })

  it('迟来的临修回报结到正式作业下', () => {
    const kase = verifiedCase()
    addIncident(kase, { id: 'INC-A', coordinate: 'assets/app-old.js:3:8', assignee: '临修甲班' })
    submitArchive(kase, { mode: 'merged' })
    const result = recordIncidentReport(kase, { incidentId: 'INC-A', by: '临修甲班', text: '甲处已开工' })
    expect(result.target).toBe('formal')
    expect(result.workOrderId).toBe('formal-INC-A')
    const formal = kase.workOrders.find((item) => item.id === 'formal-INC-A')!
    expect(formal.reports).toHaveLength(1)
    expect(kase.incidents[0].reports).toHaveLength(0)
  })

  it('只续领乙的维修，乙实际领到', () => {
    const kase = verifiedCase(true)
    addIncident(kase, { id: 'INC-A', coordinate: 'assets/app-old.js:3:8', assignee: '临修甲班' })
    submitArchive(kase, { mode: 'merged' })
    const board = dispatchBoard(kase)
    const order = claimWork(kase, { workOrderId: board.workOrders[0].id, assignee: '接班维修班' })
    expect(order.coordinate).toBe('assets/report-old.js:1:20')
    expect(order.status).toBe('作业中')
  })
})

describe('独立方式：临修保持独立，资料齐全才首次签收', () => {
  it('资料未齐时不签收，但排班组同时看见甲临修与旧档待办', () => {
    const kase = verifiedCase()
    addIncident(kase, { id: 'INC-A', coordinate: 'assets/app-old.js:3:8', assignee: '临修甲班' })
    const result = submitArchive(kase, { mode: 'independent' })
    expect(result.signed).toBe(false)
    expect(kase.signedAt).toBeUndefined()
    const board = dispatchBoard(kase)
    expect(board.awaitingCompletion).toBe(true)
    expect(board.incidents.map((item) => item.id)).toContain('INC-A')
    expect(() => signArchive(kase)).toThrow(/归档待补/)
  })

  it('补件后首次签收：甲出现场复核、乙出维修', () => {
    const kase = verifiedCase()
    addIncident(kase, { id: 'INC-A', coordinate: 'assets/app-old.js:3:8', assignee: '临修甲班' })
    submitArchive(kase, { mode: 'independent' })
    evidenceFromLocation(kase, {
      edition: 'ED-2024',
      file: 'assets/report-old.js',
      line: 1,
      column: 20,
      status: 'located',
      source: '../../bulletin.js',
      sourceLine: 7,
    })
    const signed = signArchive(kase)
    expect(signed.signed).toBe(true)
    const kinds = signed.workOrders.map((item) => `${item.kind}@${item.coordinate}`)
    expect(kinds).toContain('现场复核@assets/app-old.js:3:8')
    expect(kinds).toContain('维修@assets/report-old.js:1:20')
  })

  it('迟来回报仍归临修单，不自动生成正式作业', () => {
    const kase = verifiedCase()
    addIncident(kase, { id: 'INC-A', coordinate: 'assets/app-old.js:3:8', assignee: '临修甲班' })
    submitArchive(kase, { mode: 'independent' })
    const result = recordIncidentReport(kase, { incidentId: 'INC-A', by: '临修甲班', text: '甲处已开工' })
    expect(result.target).toBe('incident')
    expect(kase.incidents[0].reports).toHaveLength(1)
    expect(kase.workOrders).toHaveLength(0)
  })

  it('首次签收后甲不重复派维修，乙由接班维修班领到', () => {
    const kase = verifiedCase()
    addIncident(kase, { id: 'INC-A', coordinate: 'assets/app-old.js:3:8', assignee: '临修甲班' })
    submitArchive(kase, { mode: 'independent' })
    evidenceFromLocation(kase, {
      edition: 'ED-2024',
      file: 'assets/report-old.js',
      line: 1,
      column: 20,
      status: 'located',
      source: '../../bulletin.js',
      sourceLine: 7,
    })
    signArchive(kase)
    const board = dispatchBoard(kase)
    expect(board.workOrders.map((item) => item.kind)).toEqual(['现场复核', '维修'])
    const repair = board.workOrders.find((item) => item.kind === '维修')!
    const claimed = claimWork(kase, { workOrderId: repair.id, assignee: '接班维修班' })
    expect(claimed.coordinate).toBe('assets/report-old.js:1:20')
    const recheck = board.workOrders.find((item) => item.kind === '现场复核')!
    expect(claimWork(kase, { workOrderId: recheck.id, assignee: '接班维修班' }).kind).toBe('现场复核')
    expect(kase.workOrders.find((item) => item.kind === '维修' && item.coordinate === 'assets/app-old.js:3:8')).toBeUndefined()
  })

  it('重复签收不会再发一次甲作业', () => {
    const kase = verifiedCase()
    addIncident(kase, { id: 'INC-A', coordinate: 'assets/app-old.js:3:8', assignee: '临修甲班' })
    submitArchive(kase, { mode: 'independent' })
    evidenceFromLocation(kase, {
      edition: 'ED-2024',
      file: 'assets/report-old.js',
      line: 1,
      column: 20,
      status: 'located',
      source: '../../bulletin.js',
      sourceLine: 7,
    })
    signArchive(kase)
    expect(() => signArchive(kase)).toThrow()
    expect(kase.workOrders.filter((item) => item.coordinate === 'assets/app-old.js:3:8')).toHaveLength(1)
  })
})

describe('作业完成', () => {
  it('待派作业不能直接完成，开工后可完成并结掉转正临修', () => {
    const kase = verifiedCase(true)
    addIncident(kase, { id: 'INC-A', coordinate: 'assets/app-old.js:3:8', assignee: '临修甲班' })
    submitArchive(kase, { mode: 'merged' })
    const waiting = kase.workOrders.find((item) => item.status === '待派')!
    expect(() => completeWork(kase, waiting.id)).toThrow(/尚未开工/)
    completeWork(kase, 'formal-INC-A')
    expect(kase.incidents[0].status).toBe('已结')
  })
})

describe('校验', () => {
  it('没有已核位置不能提交', () => {
    const kase = createArchiveCase({ id: 'X', edition: 'ED-1', receiptDigest: 'r' })
    expect(() => submitArchive(kase, { mode: 'merged' })).toThrow(/已核实/)
  })
})
