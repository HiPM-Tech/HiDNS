# 工作流幂等式自动重试 · 测试有效性复审（B）· 2026-12-23

> 只读复审，范围：新增/修改的 `retryOnFailure` 测试与覆盖缺口。
> 结论：测试能真实推进异步重试，不存在「完全不执行」式假绿；但初版断言偏弱，已补强。

## 假绿/弱断言（已修复）

- 间隔精度：新增 `advance(14_999)` 仍为 1 次、`advance(1)` 变 2 次，固定 15 秒。
- 落库断言：连续失败用例断言 `onRun` 被调用 4 次（首跑 + 3 次重试）、每次 failed、traceId 与原事件一致；成功用例断言成功记录来自重试。
- 取消语义：新增「无权限的新事件不取消等待中的重试」；原先只覆盖「新触发成功取代旧重试」。
- 终止原因：覆盖停用、触发条件变更；`getWorkflowById → null` 与 option-off 未单独建用例（行为由同一分支覆盖）。
- 存储写入：新增 `store-write.test.ts`，覆盖 create 写入 retryOnFailure、只改开关保留 condition/actions、`clearCondition` 清空条件、显式关闭写回 false。
- 校验：补 `retryOnFailure:null` 拒绝、false 通过。
- 前端：补列表勾选提交 true、编辑弹窗勾选提交 true；关闭/初始值未单独建用例。

## 仍需补强（未阻塞）

- 路由级合并语义（POST 省略默认 false、PUT 省略保留、PUT false 关闭、GET 返回字段、非法值 422）目前由 store/payload 用例间接覆盖，尚无 Express 路由级用例。
- 超时 + 锁占用、重试执行中到达同目标新事件、日志限流次数尚未单测。
- `RunRecord` 没有 attempt 字段，运行记录无法直接区分第几次重试；测试以 traceId + 调用次数间接断言。

## 已核实

- 无 schema/DSM 改动：`retryOnFailure` 仅存在于 `workflows.definition`（TEXT）；旧行缺省读成 false。
- 服务端 841 / 客户端 217 用例全绿，双端 `tsc` 通过。
