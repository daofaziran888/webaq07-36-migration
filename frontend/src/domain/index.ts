import * as question from './question'
import * as option from './option'
import * as answer from './answer'
import * as correction from './correction'
import * as knowledge from './knowledge'
import * as difficulty from './difficulty'
import * as paper from './paper'
import * as trace from './trace'
import * as origin from './origin'
import * as review from './review'
import * as type from './type'
import * as layout from './layout'
import * as seal from './seal'
import * as print from './print'
import * as recall from './recall'
import * as handover from './handover'
import * as report from './report'
import * as audit from './audit'
import * as archiveHandover from './archive-handover'

const DOMAINS = {
  question,
  option,
  answer,
  correction,
  knowledge,
  difficulty,
  paper,
  trace,
  origin,
  review,
  type,
  layout,
  seal,
  print,
  recall,
  handover,
  report,
  audit,
  'archive-handover': archiveHandover,
}

export function domainFor(key: string) {
  const domain = DOMAINS[key as keyof typeof DOMAINS]
  if (!domain) throw new Error(`没有登记名为 ${key} 的本地领域模块`)
  return domain
}
