// 旧档交接：把旧印次签发回执上的故障坐标，搬到新版登记后的
// 归档待补 / 维修派工流程里办理。桌面端与命令行共用这一套判断。
//
// 规则要点：
// - 一个坐标是否有证据，只看旧档里该位置是否「已核实」；
// - 旧档提交只允许正式签收一次，后续作业记在同一笔旧档下；
// - 已开工的临修不可重复派作维修；
// - 只按坐标去重会漏掉「甲独立临修 + 甲现场复核」的组合，所以复核与维修分开判重；
// - 只按旧档是否齐全重出派工会把已纳入正式作业的甲再发一次，所以先看作业归属。
import type { EntryRow } from '@/data/types'

export const MODULE = 'archive-handover'
export const ENTITY = '旧档交接'
export const NAME = '旧档交接'
export const OPERATION_TERM = '正式签收'
export const FIELDS = ["旧档编号", "印次编号", "原回执摘要", "故障坐标", "故障标识", "经手人", "登记日期", "备注"]
export const REQUIRED_FIELDS = ["旧档编号", "印次编号", "原回执摘要"]
export const STATUS_ORDER = ["待补", "待签收", "已签收", "已撤回"]
export const ACTION_RULES: Record<string, string> = { "正式签收": "已签收", "申请撤回": "已撤回" }

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
