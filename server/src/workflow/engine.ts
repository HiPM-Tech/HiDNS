import { randomUUID } from 'node:crypto';
import { createLogger } from '../lib/logger';
import { workflowEventBus, type WorkflowEvent } from './event-bus';
import type { AnyDomainEvent } from '../lib/domain-event-bus';
import type { ExpressionNode } from './expression/nodes';
import { evaluate, createEvalState } from './expression/evaluator';
import { LIMITS } from './expression/nodes';
import type { Dispatcher } from './dispatch';
import type { Principal } from './auth';
import { digestArgs, redactArgs, takeResolvedTarget, type WorkflowRunStep } from './run-steps';

const log = createLogger('Workflow').sub('Engine');

/** 单次运行的硬上界（设计 §7.4：整体运行 30s） */
const RUN_TIMEOUT_MS = 30_000;

/** 互斥锁硬上界 = 运行超时 × 该倍数（防底层卡死时永久占用） */
const LOCK_TTL_FACTOR = 4;

/**
 * 幂等式自动重试的固定间隔：每 15 秒一次，直到成功或被同一工作流的下一次匹配触发取代。
 * 设计依据：工作流「幂等式」开关（retryOnFailure）；日志限流遵守 root.ai.md §日志相关 9。
 */
const RETRY_INTERVAL_MS = 15_000;

/** 重试日志限流：首次与每 10 次记录一次，带累计次数（root.ai.md §日志相关 9） */
function shouldLogRetry(attempt: number): boolean {
  return attempt === 1 || attempt % 10 === 0;
}

/**
 * 只有「上游超时 / 错误」才值得重试：
 * - 权限（AuthorizationError）、表达式/配置（ExpressionError）、未实现动作不重试；
 * - 出站请求只重试 TIMEOUT / FETCH_FAILED，其余拒绝原因属于配置错误；
 * - 其余动作异常（DNS 提供商写入失败、通知发送失败等）视为上游失败，可重试。
 */
export function isRetryableFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const message = error.message;
  // 执行身份问题属于永久错误：重试不会恢复，反而会每 15 秒写一条失败运行记录
  if (/工作流缺少创建者|工作流创建者不存在|工作流创建者已停用/.test(message)) return false;
  switch (error.name) {
    case 'AuthorizationError':
    case 'ExpressionError':
    case 'ActionNotImplementedError':
      return false;
    case 'UpstreamActionError':
      // 动作层已按厂商错误类型判定：凭据/值非法/记录冲突为永久错误
      return (error as { retryable?: boolean }).retryable !== false;
    case 'OutboundRejectedError': {
      const code = (error as { code?: string }).code;
      return code === 'TIMEOUT' || code === 'FETCH_FAILED';
    }
    default:
      break;
  }
  // 未包装的上游错误（读接口/通知等）：按常见永久错误文案兜底，其余视为可重试
  if (/forbidden|unauthorized|invalidaccesskeyid|signature|accessdenied|notauthorized|权限不足|无权访问|鉴权/i.test(message)) return false;
  if (/recordvalueinvalid|记录的值不正确|invalid content|记录值非法|invalidparameter|already exists|domainrecordduplicate|记录已存在|not found|不存在/i.test(message)) return false;
  return true;
}

interface RetryState {
  readonly event: AnyDomainEvent;
  /** 即将执行的重试序号（首次重试为 1） */
  readonly attempt: number;
  readonly generation: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface RecordChangedTrigger {
  readonly type: 'record.changed';
  readonly recordTypes: ReadonlyArray<'A' | 'AAAA'>;
}

export interface DomainChangedTrigger {
  readonly type: 'domain.changed';
  /** 关心的字段；缺省表示任意字段变更都触发 */
  readonly fields?: readonly string[];
}

export interface NsChangedTrigger {
  readonly type: 'ns.changed';
  /** 关心的状态；缺省表示任意非 ok 状态变化 */
  readonly statuses?: readonly string[];
}

export interface WhoisExpiringTrigger {
  readonly type: 'whois.expiring';
  /** 仅在剩余天数 ≤ 该值时触发；缺省表示不限制 */
  readonly withinDays?: number;
}

export type WorkflowTrigger =
  | RecordChangedTrigger
  | DomainChangedTrigger
  | NsChangedTrigger
  | WhoisExpiringTrigger;

export interface WorkflowDefinition {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  /** 创建者（执行身份来源）；缺省表示不可执行 */
  readonly ownerId?: number;
  readonly trigger: WorkflowTrigger;
  readonly condition?: ExpressionNode;
  readonly actions: ExpressionNode[];
  /**
   * 幂等式自动重试（默认 false）：上游超时/错误导致运行失败时，
   * 每 15 秒以**同一事件**重跑，直到成功或被同一工作流的下一次匹配触发取代。
   * 重试会重新执行全部动作，只有幂等动作才安全。
   */
  readonly retryOnFailure?: boolean;
}

export type RunStatus = 'success' | 'failed' | 'skipped';

export interface RunRecord {
  readonly workflowId: string;
  readonly traceId: string;
  readonly status: RunStatus;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly error?: string;
  /** 触发本次运行的事件快照；供 `(...)` 预览与事后追溯使用 */
  readonly event?: AnyDomainEvent;
  /** 本次运行的深度（此前 engine 持有但从未落库） */
  readonly depth?: number;
  /** 逐步执行记录（设计 §3.6）：动作、状态、耗时、脱敏后的实参、错误 */
  readonly steps?: WorkflowRunStep[];
  /** 失败是否属于可重试的上游超时/错误（仅内部调度用，不落库） */
  readonly retryable?: boolean;
}

export interface EngineDeps {
  listWorkflows(): Promise<WorkflowDefinition[]>;
  resolvePrincipal(workflow: WorkflowDefinition, event: AnyDomainEvent): Promise<Principal>;
  dispatch: Dispatcher;
  /** 按 id 取工作流（含禁用）；缺省时退回 listWorkflows —— 后者在生产只含启用项 */
  getWorkflowById?(id: string): Promise<WorkflowDefinition | null>;
  /** 单次运行硬超时（毫秒）；默认 30s，测试可注入 */
  runTimeoutMs?: number;
  /** 失败自动重试间隔（毫秒）；默认 15s，测试可注入 */
  retryIntervalMs?: number;
  /** 租户边界：工作流 owner 是否有权访问该事件域名 */
  canAccessDomain?(workflow: WorkflowDefinition, domain: { id: number; name: string }): Promise<boolean>;
  onRun?(record: RunRecord): Promise<void> | void;
  now?(): number;
}

/**
 * 工作流引擎：触发器匹配 → 条件求值 → 顺序执行动作。
 * 设计依据：§7.1 执行模型
 *
 * 约束：
 * 1. 订阅必须在 start() 内建立，**禁止模块作用域副作用**；
 * 2. 单个工作流失败不得影响其它工作流；
 * 3. 每个动作都必须经 dispatch()（内含 authorize()）。
 */
export class WorkflowEngine {
  private unsubscribe: (() => void) | null = null;
  /** 同一工作流+同一目标不允许并发执行；value 为本次持有的 token，防旧 worker 删新锁 */
  private readonly inFlight = new Map<string, string>();
  /** 每个工作流最多一条等待中的重试链（新触发会取消并取代旧链） */
  private readonly retries = new Map<string, RetryState>();
  /** 取消代次：取消后旧定时器/旧回调不得继续续约 */
  private readonly retryGenerations = new Map<string, number>();

  constructor(
    private readonly deps: EngineDeps,
    private readonly bus = workflowEventBus,
  ) {}

  start(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = this.bus.subscribe((event) => {
      void this.handleEvent(event).catch((error) => {
        log.error('engine handleEvent failed', { error: (error as Error).message });
      });
    });
    log.info('workflow engine started');
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const [workflowId, state] of this.retries) {
      if (state.timer) clearTimeout(state.timer);
      this.retryGenerations.set(workflowId, (this.retryGenerations.get(workflowId) ?? 0) + 1);
    }
    this.retries.clear();
    this.retryGenerations.clear();
  }

  /** 取消该工作流等待中的重试（新触发、停用/删除、引擎停止） */
  cancelRetry(workflowId: string): void {
    const state = this.retries.get(workflowId);
    if (state?.timer) clearTimeout(state.timer);
    if (state) this.retries.delete(workflowId);
    this.retryGenerations.set(workflowId, (this.retryGenerations.get(workflowId) ?? 0) + 1);
  }

  private targetKey(event: AnyDomainEvent): string {
    const domainKey = String(event.domain.id || event.domain.name);
    return event.type === 'record.changed' ? `${domainKey}:${event.record.id}` : domainKey;
  }

  private flightKeyFor(workflowId: string, event: AnyDomainEvent): string {
    return `${workflowId}:${this.targetKey(event)}`;
  }

  /**
   * 安排一次重试：同一工作流只保留一条重试链。
   * 新的失败/新周期会覆盖旧定时器；取消通过 retryGenerations 让旧回调失效。
   */
  private scheduleRetry(workflowId: string, event: AnyDomainEvent, attempt: number): void {
    const interval = this.deps.retryIntervalMs ?? RETRY_INTERVAL_MS;
    this.cancelRetry(workflowId);
    const generation = this.retryGenerations.get(workflowId) ?? 0;
    const timer = setTimeout(() => {
      void this.runRetry(workflowId, generation, attempt).catch((error) => {
        if (shouldLogRetry(attempt)) {
          log.error('workflow retry task failed', {
            workflowId,
            attempt,
            error: (error as Error)?.message,
          });
        }
      });
    }, interval);
    timer.unref?.();
    this.retries.set(workflowId, { event, attempt, generation, timer });
    if (shouldLogRetry(attempt)) {
      log.warn('workflow retry scheduled', {
        workflowId,
        attempt,
        delayMs: interval,
        domainId: event.domain.id,
        domainName: event.domain.name,
      });
    }
  }

  private async runRetry(workflowId: string, generation: number, attempt: number): Promise<void> {
    const state = this.retries.get(workflowId);
    if (!state || state.generation !== generation || state.timer === null) return;
    state.timer = null;
    this.retries.delete(workflowId);
    if ((this.retryGenerations.get(workflowId) ?? 0) !== generation) return;

    let workflow: WorkflowDefinition | null;
    try {
      workflow = this.deps.getWorkflowById
        ? await this.deps.getWorkflowById(workflowId)
        : (await this.deps.listWorkflows()).find((item) => item.id === workflowId) ?? null;
    } catch (error) {
      if (shouldLogRetry(attempt)) {
        log.error('workflow retry reload failed', {
          workflowId,
          attempt,
          error: (error as Error).message,
        });
      }
      if ((this.retryGenerations.get(workflowId) ?? 0) !== generation) return;
      this.scheduleRetry(workflowId, state.event, attempt + 1);
      return;
    }

    if (!workflow || !workflow.enabled || !workflow.retryOnFailure) {
      log.info('workflow retry stopped', {
        workflowId,
        attempt,
        reason: !workflow ? 'missing' : !workflow.enabled ? 'disabled' : 'option-off',
      });
      return;
    }
    // 触发条件可能已被修改：旧事件不再匹配就停止，不能拿旧事件继续跑新规则
    if (!this.matches(workflow, state.event)) {
      log.info('workflow retry stopped', { workflowId, attempt, reason: 'trigger-changed' });
      return;
    }
    if ((this.retryGenerations.get(workflowId) ?? 0) !== generation) return;

    if (this.deps.canAccessDomain) {
      let allowed: boolean;
      try {
        allowed = await this.deps.canAccessDomain(workflow, state.event.domain);
      } catch (error) {
        if (shouldLogRetry(attempt)) {
          log.error('workflow retry access check failed', {
            workflowId,
            attempt,
            error: (error as Error).message,
          });
        }
        if ((this.retryGenerations.get(workflowId) ?? 0) !== generation) return;
        this.scheduleRetry(workflowId, state.event, attempt + 1);
        return;
      }
      if (!allowed) {
        log.warn('workflow retry stopped: no domain access', {
          workflowId,
          attempt,
          domainId: state.event.domain.id,
          domainName: state.event.domain.name,
        });
        return;
      }
    }
    if ((this.retryGenerations.get(workflowId) ?? 0) !== generation) return;

    const flightKey = this.flightKeyFor(workflow.id, state.event);
    if (this.inFlight.has(flightKey)) {
      // 上一次底层执行尚未真正结束（运行超时后动作仍在跑），或新事件正在执行：
      // 不能放锁重入，过一个间隔再试。
      if (shouldLogRetry(attempt)) {
        log.warn('workflow retry postponed: in-flight', { workflowId, attempt, flightKey });
      }
      this.scheduleRetry(workflowId, state.event, attempt + 1);
      return;
    }

    const flightToken = newTraceId();
    this.inFlight.set(flightKey, flightToken);
    let record: RunRecord;
    try {
      record = await this.executeOne(workflow, state.event, 'event', undefined, flightKey, flightToken, attempt);
    } catch (error) {
      if (shouldLogRetry(attempt)) {
        log.error('workflow retry run failed', {
          workflowId,
          attempt,
          error: (error as Error).message,
        });
      }
      if ((this.retryGenerations.get(workflowId) ?? 0) !== generation) return;
      this.scheduleRetry(workflowId, state.event, attempt + 1);
      return;
    }
    await this.report([record]);

    if ((this.retryGenerations.get(workflowId) ?? 0) !== generation) return;
    if (record.status === 'success') {
      log.info('workflow retry succeeded', { workflowId, attempt, traceId: record.traceId });
      return;
    }
    if (record.status === 'skipped') {
      log.info('workflow retry stopped: skipped', { workflowId, attempt, error: record.error });
      return;
    }
    if (record.retryable === false) {
      log.warn('workflow retry stopped: non-retryable', { workflowId, attempt, error: record.error });
      return;
    }
    this.scheduleRetry(workflowId, state.event, attempt + 1);
  }

  private matches(workflow: WorkflowDefinition, event: AnyDomainEvent): boolean {
    if (!workflow.enabled) return false;
    if (workflow.trigger.type !== event.type) return false;

    if (event.type === 'record.changed') {
      return workflow.trigger.type === 'record.changed'
        ? workflow.trigger.recordTypes.includes(event.record.type)
        : false;
    }

    if (event.type === 'domain.changed') {
      if (workflow.trigger.type !== 'domain.changed') return false;
      const wanted = workflow.trigger.fields;
      if (!wanted || wanted.length === 0) return true;
      return event.changedFields.some((field) => wanted.includes(field));
    }

    if (event.type === 'ns.changed') {
      if (workflow.trigger.type !== 'ns.changed') return false;
      const statuses = workflow.trigger.statuses;
      // 缺省表示「任意非 ok 的状态变化」——恢复（ok）不应触发修复动作
      if (!statuses || statuses.length === 0) return event.status !== 'ok';
      return statuses.includes(event.status);
    }

    if (workflow.trigger.type !== 'whois.expiring') return false;
    const within = workflow.trigger.withinDays;
    return within === undefined ? true : event.daysLeft <= within;
  }

  /**
   * 单次执行：handleEvent 与手动运行共用同一条路径。
   * 外层 30s 硬超时：挂起的动作若不设上界，会永久占用 inFlight，
   * 该工作流此后所有事件都会被记成 concurrent-run。
   */
  private async executeOne(
    workflow: WorkflowDefinition,
    event: AnyDomainEvent,
    trigger: 'event' | 'manual',
    cachedPrincipal?: Principal,
    flightKey?: string,
    flightToken?: string,
    retryAttempt?: number,
  ): Promise<RunRecord> {
    const now = this.deps.now ?? Date.now;
    const controller = new AbortController();
    const depth = event.type === 'record.changed' ? event.depth + 1 : 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const runStartedAt = new Date(now()).toISOString();
    const worker = this.runWorkflow(workflow, event, trigger, controller.signal, cachedPrincipal, retryAttempt);
    // 互斥锁只在**底层工作真正结束**后释放：超时只是提前返回结果，
    // 底层 dispatch 可能仍在跑（动作层未消费 signal），此时放锁会导致重复写入。
    if (flightKey) {
      // 释放前校验 token：强制放锁后旧 worker 结束时不得删掉**新**运行的锁
      const release = () => {
        if (this.inFlight.get(flightKey) === flightToken) this.inFlight.delete(flightKey);
      };
      // 兜底：底层若永不返回（连接层卡死），锁不能永久占用 —— 超过硬上界后强制释放并告警
      const forceRelease = setTimeout(() => {
        if (this.inFlight.get(flightKey) === flightToken) {
          this.inFlight.delete(flightKey);
          log.error('in-flight lock force released', { flightKey });
        }
      }, (this.deps.runTimeoutMs ?? RUN_TIMEOUT_MS) * LOCK_TTL_FACTOR);
      forceRelease.unref?.();
      void worker
        .catch(() => undefined)
        .then(() => {
          clearTimeout(forceRelease);
          release();
        });
    }

    const timeout = new Promise<RunRecord>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({
          workflowId: workflow.id,
          traceId: event.traceId,
          status: 'failed',
          startedAt: runStartedAt,
          finishedAt: new Date(now()).toISOString(),
          error: `运行超时（>${this.deps.runTimeoutMs ?? RUN_TIMEOUT_MS}ms）`,
          event,
          depth,
          retryable: true,
        });
      }, this.deps.runTimeoutMs ?? RUN_TIMEOUT_MS);
    });

    try {
      // 超时返回 failed 记录而不是抛错：否则整批运行记录丢失、后续工作流被饿死
      const record = await Promise.race([worker, timeout]);
      return { ...record, depth };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async runWorkflow(
    workflow: WorkflowDefinition,
    event: AnyDomainEvent,
    trigger: 'event' | 'manual',
    signal: AbortSignal,
    cachedPrincipal?: Principal,
    retryAttempt?: number,
  ): Promise<RunRecord> {
    const now = this.deps.now ?? Date.now;
    const traceId = event.traceId;
    const startedAt = new Date(now()).toISOString();
    const vars: Record<string, unknown> = {};
    // 逐步记录声明在 try 外：失败分支也要带上已完成的那几步
    const steps: WorkflowRunStep[] = [];

    try {
      const principal = cachedPrincipal ?? (await this.deps.resolvePrincipal(workflow, event));
      // 防循环第二层：动作产生的写入事件深度 +1，并由总线按 maxDepth 丢弃
      const eventDepth = event.type === 'record.changed' ? event.depth : 0;
      // 逐步记录（设计 §3.6）：记录的是求值后的实参，且经过脱敏
      const call = async (action: string, args: Record<string, unknown>) => {
        const stepStarted = now();
        const input = redactArgs(args);
        const inputDigest = digestArgs(args);
        try {
          const result = await this.deps.dispatch(action, principal, args, {
          trigger,
          triggerType: trigger === 'manual' ? 'manual' : event.type,
          vars,
          traceId: event.traceId,
          depth: eventDepth + 1,
            signal,
            resource: { domainId: event.domain.id, domainName: event.domain.name },
          });
          // 解析结果走侧通道：handler 旁挂在返回值上，这里取走后一并删除，不进 DSL 可见返回值
          const resolvedTarget = takeResolvedTarget(result);
          steps.push({ action, status: 'success', durationMs: now() - stepStarted, input, inputDigest, resolvedTarget });
          return result;
        } catch (error) {
          steps.push({
            action,
            status: 'failed',
            durationMs: now() - stepStarted,
            input,
            inputDigest,
            error: (error as Error).message,
          });
          throw error;
        }
      };

      // 限额必须是**运行级**：condition 与全部 action 共享同一份 calls/deadline，
      // 否则每个根节点各拿一份预算，单次运行上限被放大为「根数 × 50」。
      const evalState = createEvalState(now);
      const evalCtx = { event: event as unknown as Record<string, unknown>, vars, call, now, signal };
      // nodes 与 deadline 都是「单表达式」口径（与保存期一致）；
      // 动作耗时绝不能计入求值超时，否则慢动作会让后续根节点误报 TIMEOUT。
      // calls 与 runNodes 才是运行级上界。
      const resetNodes = () => {
        evalState.nodes = 0;
        evalState.deadline = now() + LIMITS.timeoutMs;
      };

      if (workflow.condition) {
        resetNodes();
        const passed = await evaluate(workflow.condition, evalCtx, evalState);
        if (!passed) {
          return {
            workflowId: workflow.id,
            traceId,
            status: 'skipped',
            startedAt,
            finishedAt: new Date(now()).toISOString(),
            event,
            steps,
          };
        }
      }

      for (const action of workflow.actions) {
        resetNodes();
        await evaluate(action, evalCtx, evalState);
      }

      return {
        workflowId: workflow.id,
        traceId,
        status: 'success',
        startedAt,
        finishedAt: new Date(now()).toISOString(),
        event,
        steps,
      };
    } catch (error) {
      const message = (error as Error).message;
      const retryable = isRetryableFailure(error);
      // 重试路径每 15 秒一次：只在首次与每 10 次记录，避免日志刷屏（root.ai.md §日志相关 9）
      if (!retryAttempt || shouldLogRetry(retryAttempt) || !retryable) {
        log.warn('workflow run failed', {
          workflowId: workflow.id,
          error: message,
          ...(retryAttempt ? { attempt: retryAttempt } : {}),
        });
      }
      return {
        workflowId: workflow.id,
        traceId,
        status: 'failed',
        startedAt,
        finishedAt: new Date(now()).toISOString(),
        error: message,
        event,
        steps,
        retryable,
      };
    }
  }

  /** 返回落库失败的条数（手动运行据此决定是否报告成功） */
  private async report(records: RunRecord[]): Promise<number> {
    // 并行落库：每条独立 try，互不影响；串行会让 N 个工作流的写入延迟叠加
    const results = await Promise.allSettled(
      records.map(async (record) => {
        await this.deps.onRun?.(record);
      }),
    );
    let failures = 0;
    for (const result of results) {
      if (result.status === 'rejected') {
        failures += 1;
        log.error('onRun hook failed', { error: (result.reason as Error)?.message });
      }
    }
    return failures;
  }

  async handleEvent(event: AnyDomainEvent): Promise<RunRecord[]> {
    const workflows = await this.deps.listWorkflows();
    const records: RunRecord[] = [];
    const principalCache = new Map<number, Principal>();

    for (const workflow of workflows) {
      if (!this.matches(workflow, event)) continue;

      // 租户边界：owner 无权访问事件域名时不得执行（否则工作流会越权写他人域名）
      if (this.deps.canAccessDomain && !(await this.deps.canAccessDomain(workflow, event.domain))) {
        // 必须留痕：工作流侧的可访问集合与 HTTP 层口径不同（不含团队授权与超管旁路），
        // 静默跳过会让「工作流配了却不触发」无从排查。
        log.warn('workflow skipped: no domain access', {
          workflowId: workflow.id,
          ownerId: workflow.ownerId,
          domainId: event.domain.id,
          domainName: event.domain.name,
        });
        const nowIso = new Date((this.deps.now ?? Date.now)()).toISOString();
        records.push({
          workflowId: workflow.id,
          traceId: event.traceId,
          status: 'skipped',
          startedAt: nowIso,
          finishedAt: nowIso,
          error: 'no-domain-access',
          event,
        });
        continue;
      }

      // 并发保护：只对**同一工作流 + 同一目标域名（+ 同一记录）**的重入跳过。
      // 键里必须带域名：否则 ns.changed 一批多个域名时只有第一个能执行，其余被静默丢弃。
      const flightKey = this.flightKeyFor(workflow.id, event);

      // 执行身份在**取锁之前**解析：解析卡死时不得把锁永久占住
      let principal = principalCache.get(workflow.ownerId ?? 0);
      if (!principal) {
        try {
          // 同一事件里同一 owner 只解析一次（避免每个工作流各查一次用户表）
          principal = await this.deps.resolvePrincipal(workflow, event);
          principalCache.set(workflow.ownerId ?? 0, principal);
        } catch (error) {
          // 解析失败只影响这一个工作流：否则整批运行记录丢失且后续工作流不再评估
          const nowIso = new Date((this.deps.now ?? Date.now)()).toISOString();
          const retryable = isRetryableFailure(error);
          records.push({
            workflowId: workflow.id,
            traceId: event.traceId,
            status: 'failed',
            startedAt: nowIso,
            finishedAt: nowIso,
            error: (error as Error).message,
            event,
            retryable,
          });
          // 与动作失败保持一致：可重试的身份解析失败也进入重试链
          if (workflow.retryOnFailure === true && retryable) {
            this.scheduleRetry(workflow.id, event, 1);
          }
          continue;
        }
      }

      if (this.inFlight.has(flightKey)) {
        const nowIso = new Date((this.deps.now ?? Date.now)()).toISOString();
        records.push({
          workflowId: workflow.id,
          traceId: event.traceId,
          status: 'skipped',
          startedAt: nowIso,
          finishedAt: nowIso,
          error: 'concurrent-run',
          event,
        });
        continue;
      }

      // 只有**确实要执行**的新触发才取代等待中的重试：
      // 无权访问、执行身份解析失败、同目标并发跳过都不能悄悄丢掉重试链。
      this.cancelRetry(workflow.id);

      const flightToken = newTraceId();
      this.inFlight.set(flightKey, flightToken);
      // 锁由 executeOne 在底层工作真正结束后释放（带 token 校验）
      const record = await this.executeOne(workflow, event, 'event', principal, flightKey, flightToken);
      records.push(record);
      // 幂等式自动重试：仅事件触发、仅上游超时/错误失败；首次重试在 15 秒后
      if (workflow.retryOnFailure === true && record.status === 'failed' && record.retryable !== false) {
        this.scheduleRetry(workflow.id, event, 1);
      }
    }

    await this.report(records);
    return records;
  }

  /**
   * 手动运行：用户显式触发，**不受 enabled 与触发类型限制**，
   * 但仍走同一条 executeOne（鉴权、限额、审计完全一致）。
   * 设计依据：§4.1 `manual` 触发器。
   */
  async runSingle(workflowId: string, event: AnyDomainEvent): Promise<RunRecord | null> {
    // 手动运行不受 enabled 限制，因此不能只依赖 listEnabledDefinitions 的结果
    const workflow = this.deps.getWorkflowById
      ? await this.deps.getWorkflowById(workflowId)
      : (await this.deps.listWorkflows()).find((item) => item.id === workflowId) ?? null;
    if (!workflow) return null;

    // 手动运行是显式操作：取消等待中的自动重试，避免旧事件稍后再跑一遍
    this.cancelRetry(workflow.id);
    const flightKey = this.flightKeyFor(workflow.id, event);
    if (this.inFlight.has(flightKey)) {
      // 并发冲突不是「不存在」：返回可区分的记录，由路由映射成 409
      const nowIso = new Date((this.deps.now ?? Date.now)()).toISOString();
      return {
        workflowId: workflow.id,
        traceId: event.traceId,
        status: 'skipped',
        startedAt: nowIso,
        finishedAt: nowIso,
        error: 'concurrent-run',
        event,
      };
    }
    const flightToken = newTraceId();
    this.inFlight.set(flightKey, flightToken);
    // 锁由 executeOne 在底层工作结束后释放（带 token 校验）
    const record = await this.executeOne(workflow, event, 'manual', undefined, flightKey, flightToken);
    const failures = await this.report([record]);
    // 落库失败不得对外报告成功：否则用户看到 success 但运行记录里什么都没有
    if (failures > 0) throw new Error('运行记录写入失败');
    return record;
  }
}

export function newTraceId(): string {
  return randomUUID();
}