import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WorkflowEngine, isRetryableFailure, type WorkflowDefinition } from '../engine';
import { WorkflowEventBus, buildRecordEvent, type WorkflowEvent } from '../event-bus';
import { AuthorizationError } from '../auth';
import { UpstreamActionError } from '../actions/types';

const principal = {
  kind: 'user' as const,
  id: 'u1',
  role: 'user' as const,
  services: ['records.write', 'records.read'] as const,
  allowedDomains: '*',
  allowedWriteDomainIds: [],
};

function event(): WorkflowEvent {
  return buildRecordEvent({
    action: 'updated',
    domain: { id: 1, name: 'example.com' },
    record: { id: 'r1', name: 'www', type: 'A', value: '1.2.3.4', oldValue: '5.6.7.8' },
  }) as WorkflowEvent;
}

function wf(overrides: Partial<WorkflowDefinition> = {}): WorkflowDefinition {
  return {
    id: 'wf1',
    name: 'wf',
    enabled: true,
    trigger: { type: 'record.changed', recordTypes: ['A', 'AAAA'] },
    actions: [{ kind: 'call', action: 'dns.record.update', args: {} }],
    retryOnFailure: true,
    ...overrides,
  };
}

function makeEngine(
  workflows: WorkflowDefinition[],
  dispatch: (action: string, principal: unknown, args: Record<string, unknown>) => Promise<unknown>,
  options: {
    onRun?: (record: unknown) => void | Promise<void>;
    getWorkflowById?: (id: string) => Promise<WorkflowDefinition | null>;
    canAccessDomain?: () => Promise<boolean>;
  } = {},
) {
  return new WorkflowEngine(
    {
      listWorkflows: async () => workflows,
      getWorkflowById: options.getWorkflowById,
      resolvePrincipal: async () => principal as never,
      dispatch: dispatch as never,
      canAccessDomain: options.canAccessDomain,
      onRun: options.onRun,
      retryIntervalMs: 15_000,
    },
    new WorkflowEventBus(),
  );
}

describe('幂等式自动重试', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('上游错误后按 15 秒间隔重试，成功后停止', async () => {
    let calls = 0;
    const dispatch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error('创建记录失败');
      return 'ok';
    });
    const onRun = vi.fn();
    const engine = makeEngine([wf()], dispatch, { onRun });

    const evt = event();
    const first = await engine.handleEvent(evt);
    expect(first[0].status).toBe('failed');
    expect(dispatch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(14_999);
    expect(dispatch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(dispatch).toHaveBeenCalledTimes(2);

    // 成功之后不再有下一轮
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(onRun).toHaveBeenCalledTimes(2);
    expect(onRun).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'success', traceId: evt.traceId }));
    engine.stop();
  });

  it('连续失败会一直按 15 秒间隔重试并记录每次失败', async () => {
    const dispatch = vi.fn(async () => {
      throw new Error('上游超时');
    });
    const onRun = vi.fn();
    const evt = event();
    const engine = makeEngine([wf()], dispatch, { onRun });
    await engine.handleEvent(evt);
    expect(dispatch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(15_000);
    expect(dispatch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(dispatch).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(dispatch).toHaveBeenCalledTimes(4);
    expect(onRun).toHaveBeenCalledTimes(4);
    for (const call of onRun.mock.calls) {
      expect(call[0]).toMatchObject({ status: 'failed', traceId: evt.traceId });
    }
    engine.stop();
  });

  it('同工作流的下一次匹配触发会取消等待中的重试', async () => {
    let calls = 0;
    const dispatch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error('boom');
      return 'ok';
    });
    const engine = makeEngine([wf()], dispatch);
    await engine.handleEvent(event());
    expect(dispatch).toHaveBeenCalledTimes(1);

    // 新触发取代旧重试：新事件立即执行成功
    const next = await engine.handleEvent(event());
    expect(next[0].status).toBe('success');
    expect(dispatch).toHaveBeenCalledTimes(2);

    // 等待中的旧重试已被取消，不会再执行
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dispatch).toHaveBeenCalledTimes(2);
    engine.stop();
  });

  it('无权限的新事件不会取消等待中的重试', async () => {
    let calls = 0;
    const dispatch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error('boom');
      return 'ok';
    });
    let accessCalls = 0;
    const engine = makeEngine([wf()], dispatch, {
      canAccessDomain: async () => {
        accessCalls += 1;
        // 第 2 次（新事件）无权限；第 1 次首跑与第 3 次重试有权限
        return accessCalls !== 2;
      },
    });
    await engine.handleEvent(event());
    const skipped = await engine.handleEvent(event());
    expect(skipped[0].status).toBe('skipped');
    expect(skipped[0].error).toBe('no-domain-access');
    expect(dispatch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(15_000);
    expect(dispatch).toHaveBeenCalledTimes(2);
    engine.stop();
  });

  it('未勾选时失败不重试', async () => {
    const dispatch = vi.fn(async () => {
      throw new Error('boom');
    });
    const engine = makeEngine([wf({ retryOnFailure: false })], dispatch);
    await engine.handleEvent(event());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dispatch).toHaveBeenCalledTimes(1);
    engine.stop();
  });

  it('权限/表达式等非上游错误不重试', async () => {
    const dispatch = vi.fn(async () => {
      throw new AuthorizationError(403, '域名权限不足');
    });
    const engine = makeEngine([wf()], dispatch);
    await engine.handleEvent(event());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dispatch).toHaveBeenCalledTimes(1);
    engine.stop();
  });

  it('stop() 清理等待中的重试', async () => {
    const dispatch = vi.fn(async () => {
      throw new Error('boom');
    });
    const engine = makeEngine([wf()], dispatch);
    await engine.handleEvent(event());
    engine.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('触发条件变更后旧事件不再重试', async () => {
    const dispatch = vi.fn(async () => {
      throw new Error('boom');
    });
    const engine = makeEngine([wf()], dispatch, {
      getWorkflowById: async () =>
        wf({ trigger: { type: 'record.changed', recordTypes: ['AAAA'] } }),
    });
    await engine.handleEvent(event());
    await vi.advanceTimersByTimeAsync(15_000);
    expect(dispatch).toHaveBeenCalledTimes(1);
    engine.stop();
  });

  it('工作流在重试前被停用时终止重试', async () => {
    const dispatch = vi.fn(async () => {
      throw new Error('boom');
    });
    const engine = makeEngine([wf()], dispatch, {
      getWorkflowById: async () => ({ ...wf(), enabled: false }),
    });
    await engine.handleEvent(event());
    await vi.advanceTimersByTimeAsync(15_000);
    expect(dispatch).toHaveBeenCalledTimes(1);
    engine.stop();
  });

  it('错误分类：只有上游超时/错误可重试', () => {
    expect(isRetryableFailure(new AuthorizationError(403, 'no'))).toBe(false);
    const expression = Object.assign(new Error('bad ref'), { name: 'ExpressionError' });
    expect(isRetryableFailure(expression)).toBe(false);
    const timeout = Object.assign(new Error('timeout'), { name: 'OutboundRejectedError', code: 'TIMEOUT' });
    expect(isRetryableFailure(timeout)).toBe(true);
    const denied = Object.assign(new Error('denied'), { name: 'OutboundRejectedError', code: 'METHOD_DENIED' });
    expect(isRetryableFailure(denied)).toBe(false);
    expect(isRetryableFailure(new Error('创建记录失败'))).toBe(true);
    expect(isRetryableFailure(new UpstreamActionError('创建记录失败：InvalidParameter.RecordValueInvalid', false))).toBe(false);
    expect(isRetryableFailure(new UpstreamActionError('创建记录失败：Throttling.User', true))).toBe(true);
    expect(isRetryableFailure(new Error('创建记录失败：InvalidAccessKeyId.NotFound'))).toBe(false);
  });
});
