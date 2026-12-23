# 工作流幂等式自动重试 · 并发/生命周期复审（A）· 2026-12-23

> 只读复审，范围：未提交的 `retryOnFailure` 改动（engine/store/routes/validate/client/docs/tests）。
> 结论：需修复后合并；两个 P1 已全部修复，P2 部分跟进。

## P1（已修复）

| 问题 | 证据 | 处理 |
|---|---|---|
| 永久错误被无限重试：适配器吞异常返回 null，动作层抛通用 `Error('创建记录失败')`，引擎默认判为可重试 → 凭据失效/值非法/记录冲突每 15 秒重试一次且无上限 | `engine.ts` 的 `isRetryableFailure` 默认分支；`actions/dns/record.ts` 通用错误 | 新增 `UpstreamActionError` 携带 `retryable`；`provider-errors` 新增 `classifyProviderError` / `isRetryableProviderError`，值/冲突/凭据等永久错误不重试，限流与明确网络/5xx 才重试 |
| 新触发在 `canAccessDomain` / `inFlight` 检查之前取消重试 → 被跳过的事件会掐断重试链 | `engine.ts` 中 `cancelRetry` 早于权限与并发检查 | 将 `cancelRetry` 移到确实要取锁执行之前；无权限、身份解析失败、同目标并发跳过均不取消原重试 |

## P2（已处理）

- 重试前重新执行 `matches(workflow, event)`，触发条件改过后不再用旧事件跑新规则。
- 工作流 PUT/DELETE 调用 `cancelWorkflowRetry`，停用/改配置/删除立即生效。
- 身份解析失败的 failed 记录也按错误分类进入重试链。
- 引擎自身重试日志首次与每 10 次记录并带 attempt，符合 `root.ai.md` §日志相关 9。

## 已知残留

- 下游 DNS 适配器自身的 `log.error` 未做全局限流：重试每 15 秒触发一次上游失败时，适配器仍会各打一条。属既有日志点，不在本次重试引擎内。
- 重试状态仅存进程内存，重启丢失（已在设计文档注明）。
- 运行超时后 `forceRelease` 释放锁时，重试可能与仍未结束的旧 worker 重叠；依赖「仅幂等动作开启」的约定。
