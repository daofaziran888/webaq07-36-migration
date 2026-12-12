# 试卷审校编辑台

编辑试卷题目，标注审校意见与修改痕迹，保存后可按版本对比审校过程。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 题目编辑 | `question` | 题目编辑 | 题目标题、题目正文、试卷编号 |
| 选项编排 | `option` | 选项编排 | 题目编号、选项编号、选项内容 |
| 答案设置 | `answer` | 答案设置 | 题目编号、正确答案、评分规则 |
| 审校意见 | `correction` | 审校意见 | 题目编号、意见类型、意见内容 |
| 知识点标注 | `knowledge` | 知识点标注 | 题目编号、知识点名称、认知层次 |
| 难度等级 | `difficulty` | 难度等级 | 题目编号、预估难度、区分度指标 |
| 试卷组合 | `paper` | 试卷组合 | 试卷编号、组卷方案、总分值 |
| 修改痕迹 | `trace` | 修改痕迹 | 题目编号、修改前文本、修改后文本 |
| 题目来源 | `origin` | 题目来源 | 题目编号、来源年份、原始出处 |
| 复核记录 | `review` | 复核记录 | 题目编号、复核结论、复核日期 |
| 题型分类 | `type` | 题型分类 | 分类名称、答题方式、计分规则 |
| 版面排布 | `layout` | 版面排布 | 试卷编号、题目顺序、页面对应 |
| 密封信息 | `seal` | 密封信息 | 试卷编号、密级标签、启用时间 |
| 印制登记 | `print` | 印制登记 | 试卷编号、印刷数量、领用单位 |
| 回收记录 | `recall` | 回收记录 | 试卷编号、回收数量、销毁日期 |
| 审校交接 | `handover` | 审校交接 | 试卷编号、交出审校员、接手审校员 |
| 统计报表 | `report` | 统计报表 | 试卷编号、审校通过率、平均难度 |
| 质量稽核 | `audit` | 质量稽核 | 试卷编号、稽核结论、稽核日期 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `exam-proof-desk:entries` 这一项，或调用 `resetModule(模块)`。

## 印制校样与构建交付

在「印制校样」登记试卷号、题号、正文和用途。校样预览保留段落、强调和列表，按题准印或退回。选择签发试卷后，下载的考生校样只包含该卷用途为考生且已准印的题目，内部备注保留在本地工作台。

维护人员在 `frontend` 目录执行 `INTERNAL_DEBUG=1 npm run build`，然后执行 `npm run publish-proof -- EDITION-01` 生成一次印次交付。部署只使用 `proof-releases/EDITION-01/public`。同一印次的 `private` 保存构建调试资料和签发回执，应留在维护端。已签发印次目录不会被同名指令覆盖。维护人员可以执行 `npm run locate-proof -- proof-releases/EDITION-01 assets/<脚本名>.js <行号> <列号>`，按签发回执核对脚本和调试资料并定位源码。

### 旧印次登记迁移与旧档交接

旧印次原目录下线后，维护人员把原签发目录迁入新版交付登记：

```bash
cd frontend
npm run proof-registry -- migrate --source proof-releases/EDITION-01 --registry proof-registry
npm run proof-registry -- verify --edition EDITION-01 --registry proof-registry
```

迁移以原签发回执为唯一凭据：只收录回执列出的公开文件与私有映射，公开目录副本里
多出来的组内清单等文件留在旧副本，不会进入新登记。回执登记过但当前缺失的映射记为
「待补」，同一印次的其他坐标仍可定位。`locate` 对缺件坐标返回 `归档待补` 而不是
「文件不存在」：

```bash
npm run proof-registry -- locate --edition EDITION-01 --registry proof-registry \
  --file assets/app-xxxx.js --line 27 --column 17114
```

补证只接受与原回执 sha256 一致的映射，另一印次的同名脚本会被拒绝；补证记录追加在
`editions/<印次>/supplements.json`，不会覆盖历史。重领公开包只输出原回执列出的文件，
不含 `.map`、私有回执或组内清单：

```bash
npm run proof-registry -- supplement --edition EDITION-01 --registry proof-registry \
  --file assets/app-xxxx.js --map /path/to/app-xxxx.js.map
npm run proof-registry -- reissue --edition EDITION-01 --registry proof-registry \
  --output handover-bundle
```

旧档的实际交接用 `npm run archive-handover --` 办理，规则只依赖原回执和原坐标：

- `prepare`：用原回执和坐标实际定位，已核位置记录原源行，缺件位置保留待补；
- `submit --mode merged`：把已开工临修纳为旧档第一笔正式作业，旧档随即首次签收，
  迟来的临修回报结到这笔正式作业下；
- `submit --mode independent`：临修保持独立，旧档等资料齐全后由 `sign` 首次签收，
  对已开工位置发现场复核、对剩余位置发维修；迟来回报仍归临修单；
- `dispatch` / `claim`：排班组只续领未开工的作业，已开工的位置不会被重复派作维修。

两种方式都支持在 `supplement` 之后用 `refresh` 重新定位同一坐标，恢复原源行。
