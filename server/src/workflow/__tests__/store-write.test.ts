import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { WorkflowRow } from '../../db/bal/business-adapter';

const mocks = vi.hoisted(() => ({
  getById: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
}));

vi.mock('../../db/bal/business-adapter', () => ({
  WorkflowOperations: {
    getById: mocks.getById,
    create: mocks.create,
    update: mocks.update,
  },
}));

import { createWorkflow, updateWorkflow } from '../store';

function row(overrides: Partial<WorkflowRow> = {}): WorkflowRow {
  return {
    id: 7,
    name: 'wf',
    owner_id: 3,
    enabled: 1,
    trigger_type: 'record.changed',
    trigger_config: JSON.stringify({ recordTypes: ['A'] }),
    definition: JSON.stringify({
      condition: { kind: 'literal', value: true },
      actions: [{ kind: 'call', action: 'dns.record.update', args: {} }],
      retryOnFailure: false,
    }),
    created_at: '2026-10-19T00:00:00.000Z',
    updated_at: '2026-10-19T00:00:00.000Z',
    ...overrides,
  };
}

function lastDefinition(): Record<string, unknown> {
  const patch = mocks.update.mock.calls.at(-1)?.[1] as { definition?: string };
  expect(patch?.definition).toBeTypeOf('string');
  return JSON.parse(patch.definition!) as Record<string, unknown>;
}

describe('工作流写入路径', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.update.mockResolvedValue(undefined);
    mocks.create.mockResolvedValue(9);
  });

  it('createWorkflow 把 retryOnFailure 写进 definition', async () => {
    await createWorkflow({
      name: 'wf',
      ownerId: 3,
      enabled: true,
      triggerType: 'record.changed',
      triggerConfig: { recordTypes: ['A'] },
      actions: [],
      retryOnFailure: true,
    });
    const data = mocks.create.mock.calls[0][0] as { definition: string };
    expect(JSON.parse(data.definition)).toMatchObject({ retryOnFailure: true, actions: [] });
  });

  it('只改重试开关时保留 condition/actions', async () => {
    mocks.getById.mockResolvedValue(row());
    await updateWorkflow(7, { retryOnFailure: true });
    const definition = lastDefinition();
    expect(definition.condition).toEqual({ kind: 'literal', value: true });
    expect(definition.actions).toEqual([{ kind: 'call', action: 'dns.record.update', args: {} }]);
    expect(definition.retryOnFailure).toBe(true);
  });

  it('clearCondition 显式清空条件（不被旧值回填）', async () => {
    mocks.getById.mockResolvedValue(row());
    await updateWorkflow(7, { clearCondition: true, retryOnFailure: true });
    const definition = lastDefinition();
    expect(definition.condition).toBeUndefined();
    expect(definition.retryOnFailure).toBe(true);
  });

  it('显式关闭重试时写回 false', async () => {
    mocks.getById.mockResolvedValue(row({ definition: JSON.stringify({ actions: [], retryOnFailure: true }) }));
    await updateWorkflow(7, { retryOnFailure: false });
    const definition = lastDefinition();
    expect(definition.retryOnFailure).toBe(false);
  });
});
