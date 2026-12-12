// 旧档交接与维修派工的纯逻辑。桌面端页面和命令行脚本共用这一份判断，
// 不依赖 localStorage，也不直接读文件，便于在验收环境里复算。
//
// 一个旧档 = 一份原签发回执 + 若干故障坐标。坐标只有两种有意义的证据状态：
// - located：凭原回执和原坐标实际定位到了原源行；
// - pending：原回执有登记但当前缺私有映射，保留归档待补。
//
// 旧档正式签收后，后续作业都记在同一笔旧档下；临修单可以独立存在，
// 也可以在首次办理时被纳为旧档的第一个正式作业。两种方式的派工结果不同，
// 因此不能只按坐标去重，也不能只按「旧档已齐备」重出派工。

export type LocationStatus = 'located' | 'pending'
export type ArchiveMode = 'merged' | 'independent'
export type WorkKind = '维修' | '现场复核'
export type WorkStatus = '待派' | '作业中' | '已完成'
export type IncidentStatus = '作业中' | '转正' | '已结'

export interface ArchiveLocation {
  edition: string
  file: string
  line: number
  column: number
  status: LocationStatus
  source?: string
  sourceLine?: number
  sourceColumn?: number
  /** 缺件时的说明，保留待补原因。 */
  note?: string
}

export interface WorkReport {
  at: string
  by: string
  text: string
  incidentId?: string
}

export interface WorkOrder {
  id: string
  archiveId: string
  kind: WorkKind
  coordinate: string
  status: WorkStatus
  assignee: string
  formal: boolean
  origin: '旧档' | '临修转正'
  incidentId?: string
  reports: WorkReport[]
  acceptedAt?: string
}

export interface Incident {
  id: string
  archiveId: string
  coordinate: string
  assignee: string
  status: IncidentStatus
  openedAt: string
  reports: WorkReport[]
  linkedWorkOrder?: string
}

export interface ArchiveCase {
  id: string
  edition: string
  receiptDigest: string
  mode?: ArchiveMode
  locations: ArchiveLocation[]
  incidents: Incident[]
  workOrders: WorkOrder[]
  submittedAt?: string
  signedAt?: string
  /** 旧档还在等资料齐全，排班组要能看到这笔待办。 */
  awaitingCompletion: boolean
  events: string[]
}

export interface DispatchView {
  archiveId: string
  signed: boolean
  awaitingCompletion: boolean
  incidents: Incident[]
  workOrders: WorkOrder[]
  pending: ArchiveLocation[]
  note: string
}

export function coordinateOf(location: Pick<ArchiveLocation, 'file' | 'line' | 'column'>): string {
  return `${location.file}:${location.line}:${location.column}`
}

export function createArchiveCase(input: {
  id: string
  edition: string
  receiptDigest: string
  now?: string
}): ArchiveCase {
  if (!input.id.trim()) throw new Error('旧档编号不能为空')
  if (!input.edition.trim()) throw new Error('旧档必须对应一个原印制次')
  if (!input.receiptDigest.trim()) throw new Error('旧档必须带原签发回执摘要')
  return {
    id: input.id,
    edition: input.edition,
    receiptDigest: input.receiptDigest,
    locations: [],
    incidents: [],
    workOrders: [],
    awaitingCompletion: false,
    events: [],
  }
}

function event(kase: ArchiveCase, at: string, text: string): void {
  kase.events.push(`${at} ${text}`)
}

function requireOpen(kase: ArchiveCase): void {
  if (!kase.submittedAt) throw new Error('旧档还没有提交给维修')
}

// 登记或更新一个故障坐标。来自另一印次的同名脚本不能混进本旧档。
export function addLocation(kase: ArchiveCase, location: ArchiveLocation, now = new Date().toISOString()): ArchiveLocation {
  if (location.edition !== kase.edition) {
    throw new Error(`坐标 ${coordinateOf(location)} 属于印次 ${location.edition}，不能记到印次 ${kase.edition} 的旧档`)
  }
  if (!location.file.includes('/') || location.line < 1 || location.column < 1) {
    throw new Error('故障坐标必须包含发布脚本路径、行号和列号')
  }
  const coordinate = coordinateOf(location)
  const existing = kase.locations.find((item) => coordinateOf(item) === coordinate)
  if (existing) {
    if (existing.status === 'located' && location.status === 'pending') return existing
    Object.assign(existing, location)
    event(kase, now, `坐标 ${coordinate} 更新为${location.status === 'located' ? '已核实' : '归档待补'}`)
    return existing
  }
  kase.locations.push({ ...location })
  event(kase, now, `登记坐标 ${coordinate}（${location.status === 'located' ? '已核实' : '归档待补'}）`)
  return kase.locations[kase.locations.length - 1]
}

export function addIncident(
  kase: ArchiveCase,
  input: { id: string; coordinate: string; assignee: string; now?: string },
): Incident {
  const at = input.now || new Date().toISOString()
  if (!kase.locations.some((item) => coordinateOf(item) === input.coordinate)) {
    throw new Error(`临修坐标 ${input.coordinate} 不在旧档里`)
  }
  if (kase.incidents.some((item) => item.id === input.id)) throw new Error(`临修单 ${input.id} 已存在`)
  if (kase.workOrders.some((item) => item.kind === '维修' && item.coordinate === input.coordinate && item.status !== '已完成')) {
    throw new Error(`坐标 ${input.coordinate} 已有维修作业，不能再开临修`)
  }
  const incident: Incident = {
    id: input.id,
    archiveId: kase.id,
    coordinate: input.coordinate,
    assignee: input.assignee,
    status: '作业中',
    openedAt: at,
    reports: [],
  }
  kase.incidents.push(incident)
  event(kase, at, `临修单 ${incident.id} 在 ${input.coordinate} 开工（${input.assignee}）`)
  return incident
}

function openIncidentFor(kase: ArchiveCase, coordinate: string): Incident | undefined {
  return kase.incidents.find((item) => item.coordinate === coordinate && item.status === '作业中')
}

function workFor(kase: ArchiveCase, coordinate: string, kind: WorkKind): WorkOrder | undefined {
  return kase.workOrders.find((item) => item.coordinate === coordinate && item.kind === kind)
}

function assertNoDuplicateRepair(kase: ArchiveCase, coordinate: string, adoptedIncidentId?: string): void {
  const existing = workFor(kase, coordinate, '维修')
  if (existing) throw new Error(`坐标 ${coordinate} 已有维修作业，不可重复派工`)
  const incident = kase.incidents.find(
    (item) => item.coordinate === coordinate
      && (item.status === '作业中' || item.status === '转正')
      && item.id !== adoptedIncidentId,
  )
  if (incident) throw new Error(`坐标 ${coordinate} 的临修已经开工，不可重复派作维修`)
}

function appendWork(
  kase: ArchiveCase,
  input: { id: string; coordinate: string; kind: WorkKind; assignee?: string; origin?: WorkOrder['origin']; incidentId?: string; status?: WorkStatus },
): WorkOrder {
  // 现场复核不是维修：它正是用来核验已开工临修的作业结果，不参与维修判重。
  // 把同一张临修纳为正式作业时，被纳的临修本身不算重复维修。
  if (input.kind === '维修') assertNoDuplicateRepair(kase, input.coordinate, input.incidentId)
  const order: WorkOrder = {
    id: input.id,
    archiveId: kase.id,
    kind: input.kind,
    coordinate: input.coordinate,
    status: input.status || '待派',
    assignee: input.assignee || '',
    formal: true,
    origin: input.origin || '旧档',
    incidentId: input.incidentId,
    reports: [],
  }
  kase.workOrders.push(order)
  return order
}

function newWorkId(kase: ArchiveCase, coordinate: string, kind: WorkKind): string {
  const base = `${kase.id}-${kind === '现场复核' ? 'recheck' : 'repair'}-${coordinate.replace(/[^A-Za-z0-9]+/g, '-')}`
  let candidate = base
  let index = 2
  while (kase.workOrders.some((item) => item.id === candidate)) {
    candidate = `${base}-${index}`
    index += 1
  }
  return candidate
}

// 提交旧档给维修。
// - merged：把已开工临修纳为旧档第一笔正式作业，旧档随即完成首次签收；
// - independent：临修保持独立，旧档等资料齐全才首次签收。
export function submitArchive(
  kase: ArchiveCase,
  input: { mode: ArchiveMode; now?: string },
): { mode: ArchiveMode; signed: boolean; adoptedIncidentId?: string } {
  if (kase.submittedAt) throw new Error('同一旧档只允许首次提交一次')
  if (input.mode !== 'merged' && input.mode !== 'independent') throw new Error('未知的交接方式')
  const verified = kase.locations.filter((item) => item.status === 'located')
  if (verified.length === 0) throw new Error('旧档还没有任何已核实的故障位置，不能提交')
  const at = input.now || new Date().toISOString()
  kase.mode = input.mode
  kase.submittedAt = at
  let adoptedIncidentId: string | undefined

  if (input.mode === 'merged') {
    for (const location of verified) {
      const coordinate = coordinateOf(location)
      const incident = openIncidentFor(kase, coordinate)
      if (incident) {
        const order = appendWork(kase, {
          id: `formal-${incident.id}`,
          coordinate,
          kind: '维修',
          assignee: incident.assignee,
          origin: '临修转正',
          incidentId: incident.id,
          status: '作业中',
        })
        order.acceptedAt = at
        incident.status = '转正'
        incident.linkedWorkOrder = order.id
        adoptedIncidentId = incident.id
        event(kase, at, `临修单 ${incident.id} 纳为旧档 ${kase.id} 的第一笔正式作业`)
      } else {
        const order = appendWork(kase, {
          id: newWorkId(kase, coordinate, '维修'),
          coordinate,
          kind: '维修',
        })
        event(kase, at, `旧档 ${kase.id} 发出维修作业 ${order.id}（${coordinate}）`)
      }
    }
    kase.signedAt = at
    kase.awaitingCompletion = false
    event(kase, at, `旧档 ${kase.id} 首次签收，${kase.locations.filter((item) => item.status === 'pending').length} 处保留归档待补`)
    return { mode: input.mode, signed: true, adoptedIncidentId }
  }

  for (const location of verified) {
    const coordinate = coordinateOf(location)
    if (openIncidentFor(kase, coordinate)) {
      event(kase, at, `坐标 ${coordinate} 的临修保持独立，旧档等资料齐全`)
    } else {
      event(kase, at, `坐标 ${coordinate} 已核实，等资料齐全后由原回执派工`)
    }
  }
  kase.awaitingCompletion = kase.locations.some((item) => item.status === 'pending')
  kase.signedAt = undefined
  event(kase, at, kase.awaitingCompletion ? '旧档资料未齐，暂不首次签收' : '旧档资料齐全，等待首次签收')
  return { mode: input.mode, signed: false }
}

// 独立方式下，资料齐全后由原回执首次签收：
// 甲处发出现场复核、乙处发出维修，复核用于核验甲已开工的作业结果。
export function signArchive(kase: ArchiveCase, now = new Date().toISOString()): { signed: boolean; workOrders: WorkOrder[] } {
  requireOpen(kase)
  if (kase.mode !== 'independent') throw new Error('该旧档已按合并方式签收，不能重复签收')
  if (kase.signedAt) throw new Error('该旧档已经首次签收，不能重复发出派工')
  const pending = kase.locations.filter((item) => item.status !== 'located')
  if (pending.length) {
    throw new Error(`旧档还有 ${pending.length} 处归档待补，资料未齐不能签收`)
  }
  const issued: WorkOrder[] = []
  for (const location of kase.locations) {
    const coordinate = coordinateOf(location)
    const incident = openIncidentFor(kase, coordinate)
    if (incident) {
      const existing = workFor(kase, coordinate, '现场复核')
      if (existing) continue
      const order = appendWork(kase, {
        id: newWorkId(kase, coordinate, '现场复核'),
        coordinate,
        kind: '现场复核',
        incidentId: incident.id,
      })
      order.acceptedAt = now
      issued.push(order)
      event(kase, now, `原回执对 ${coordinate} 发出现场复核 ${order.id}，核验临修 ${incident.id} 的作业结果`)
      continue
    }
    if (workFor(kase, coordinate, '维修')) continue
    const order = appendWork(kase, {
      id: newWorkId(kase, coordinate, '维修'),
      coordinate,
      kind: '维修',
    })
    order.acceptedAt = now
    issued.push(order)
    event(kase, now, `原回执对 ${coordinate} 发出维修 ${order.id}`)
  }
  kase.signedAt = now
  kase.awaitingCompletion = false
  event(kase, now, `旧档 ${kase.id} 资料齐全，首次签收`)
  return { signed: true, workOrders: issued }
}

// 迟到的临修回报。已转正的临修，回报结到对应的正式作业下；
// 保持独立的临修，回报仍归临修单，不自动生成正式作业。
export function recordIncidentReport(
  kase: ArchiveCase,
  input: { incidentId: string; by: string; text: string; now?: string },
): { target: 'formal' | 'incident'; workOrderId?: string; incidentId: string } {
  const incident = kase.incidents.find((item) => item.id === input.incidentId)
  if (!incident) throw new Error(`没有找到临修单 ${input.incidentId}`)
  const report: WorkReport = {
    at: input.now || new Date().toISOString(),
    by: input.by,
    text: input.text,
    incidentId: incident.id,
  }
  if (incident.status === '转正' && incident.linkedWorkOrder) {
    const order = kase.workOrders.find((item) => item.id === incident.linkedWorkOrder)
    if (!order) throw new Error('临修对应的正式作业丢失，不能结报')
    order.reports.push(report)
    event(kase, report.at, `临修 ${incident.id} 的迟到回报结到正式作业 ${order.id}`)
    return { target: 'formal', workOrderId: order.id, incidentId: incident.id }
  }
  incident.reports.push(report)
  event(kase, report.at, `临修 ${incident.id} 的回报仍归临修单`)
  return { target: 'incident', incidentId: incident.id }
}

// 排班组看到的待办。复核和维修分开判重：
// 甲的临修可能已经开工，但现场复核仍应发出；维修则不能被重复派。
export function dispatchBoard(kase: ArchiveCase): DispatchView {
  const incidents = kase.incidents.filter((item) => item.status === '作业中')
  const workOrders = kase.workOrders.filter((item) => {
    if (item.status !== '待派') return false
    if (item.kind === '维修') {
      const busy = kase.incidents.some(
        (incident) => incident.coordinate === item.coordinate
          && (incident.status === '作业中' || incident.status === '转正')
          && incident.id !== item.incidentId,
      )
      if (busy) return false
    }
    return true
  })
  const pending = kase.locations.filter((item) => item.status !== 'located')
  return {
    archiveId: kase.id,
    signed: Boolean(kase.signedAt),
    awaitingCompletion: kase.awaitingCompletion,
    incidents,
    workOrders,
    pending,
    note: kase.awaitingCompletion
      ? '旧档资料未齐，正式待办与已开工临修同时可见'
      : kase.signedAt
        ? '旧档已签收，只续领尚未开工的作业'
        : '旧档尚未签收',
  }
}

// 排班组实际领取一项工作。已开工的临修不会再被领成维修。
export function claimWork(
  kase: ArchiveCase,
  input: { workOrderId?: string; coordinate?: string; kind?: WorkKind; assignee: string; now?: string },
): WorkOrder {
  const board = dispatchBoard(kase)
  const order = board.workOrders.find((item) =>
    (input.workOrderId && item.id === input.workOrderId)
    || (!input.workOrderId && input.coordinate === item.coordinate && (!input.kind || input.kind === item.kind)),
  )
  if (!order) {
    if (input.coordinate) {
      const busy = kase.incidents.find(
        (incident) => incident.coordinate === input.coordinate && incident.status !== '已结',
      )
      if (busy) throw new Error(`坐标 ${input.coordinate} 的临修已开工（${busy.id}），不能再派维修`)
    }
    throw new Error('没有可领取的派工')
  }
  if (!input.assignee.trim()) throw new Error('领取作业必须指定作业班')
  order.assignee = input.assignee.trim()
  order.status = '作业中'
  const at = input.now || new Date().toISOString()
  event(kase, at, `作业 ${order.id}（${order.kind} ${order.coordinate}）由 ${order.assignee} 领取`)
  return order
}

export function completeWork(kase: ArchiveCase, workOrderId: string, now = new Date().toISOString()): WorkOrder {
  const order = kase.workOrders.find((item) => item.id === workOrderId)
  if (!order) throw new Error(`没有找到作业 ${workOrderId}`)
  if (order.status !== '作业中') throw new Error(`作业 ${workOrderId} 尚未开工，不能直接完成`)
  order.status = '已完成'
  const incident = order.incidentId ? kase.incidents.find((item) => item.id === order.incidentId) : undefined
  if (incident && incident.status === '转正') incident.status = '已结'
  event(kase, now, `作业 ${order.id} 已完成`)
  return order
}

export function snapshot(kase: ArchiveCase) {
  return {
    id: kase.id,
    edition: kase.edition,
    receiptDigest: kase.receiptDigest,
    mode: kase.mode,
    submittedAt: kase.submittedAt,
    signedAt: kase.signedAt,
    awaitingCompletion: kase.awaitingCompletion,
    locations: kase.locations.map((item) => ({
      coordinate: coordinateOf(item),
      edition: item.edition,
      status: item.status,
      source: item.source,
      sourceLine: item.sourceLine,
      sourceColumn: item.sourceColumn,
      note: item.note,
    })),
    incidents: kase.incidents,
    workOrders: kase.workOrders,
    events: kase.events,
  }
}

// 把一个定位结果转成旧档坐标证据。
// 定位到原源行才算核实；缺映射保留待补；另一印次的同名脚本直接拒绝。
export function evidenceFromLocation(
  kase: ArchiveCase,
  located: {
    edition: string
    file: string
    line: number
    column: number
    status: 'located' | 'pending'
    source?: string
    sourceLine?: number
    sourceColumn?: number
    message?: string
  },
  now = new Date().toISOString(),
): ArchiveLocation {
  if (located.edition !== kase.edition) {
    throw new Error(`定位结果来自印次 ${located.edition}，与旧档印次 ${kase.edition} 不符`)
  }
  const location: ArchiveLocation = {
    edition: located.edition,
    file: located.file,
    line: located.line,
    column: located.column,
    status: located.status,
  }
  if (located.status === 'located') {
    if (!located.source || !located.sourceLine) throw new Error('定位结果缺少原源行，不能记为已核实')
    location.source = located.source
    location.sourceLine = located.sourceLine
    location.sourceColumn = located.sourceColumn
  } else {
    location.note = located.message || '私有映射缺失，保留归档待补'
  }
  return addLocation(kase, location, now)
}
