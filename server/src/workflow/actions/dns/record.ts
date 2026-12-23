import type { ActionDeclaration, BrandedActionHandler } from '../types';
import { defineAction, UpstreamActionError } from '../types';
import { isRetryableProviderError } from '../../../lib/dns/provider-errors';
import type { ActionContext } from '../../auth';
import { AuthorizationError } from '../../auth';
import {
  MAX_BATCH_SIZE,
  emitRecordEvent,
  getAdapterFor,
  resolveTargetDomain,
  toRecordDto,
  type ResolvedDomain,
} from './record-deps';

/** 解析记录动作。设计依据：§5.3 动作到服务权限映射 */
export const dnsRecordActions: ActionDeclaration[] = [
  { name: 'dns.record.list', label: 'workflow.action.dns_record_list', description: 'workflow.actionDesc.dns_record_list', actionClass: 'dns.record.read', risk: 'low', service: 'records.read', dslVisible: true, params: [
    { key: 'domain', label: 'workflow.param.domain', type: 'text', required: true, suggestSource: 'domainNames' },
    { key: 'type', label: 'workflow.param.type', type: 'select', required: false, options: ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS'] },
  ] },
  { name: 'dns.record.get', label: 'workflow.action.dns_record_get', description: 'workflow.actionDesc.dns_record_get', actionClass: 'dns.record.read', risk: 'low', service: 'records.read', dslVisible: true, params: [
    { key: 'domain', label: 'workflow.param.domain', type: 'text', required: true, suggestSource: 'domainNames' },
    { key: 'recordId', label: 'workflow.param.record_id', type: 'text', required: true, hint: 'workflow.paramHint.record_id', source: 'records', sourceParams: ['domain'] },
  ] },
  { name: 'dns.record.create', label: 'workflow.action.dns_record_create', description: 'workflow.actionDesc.dns_record_create', actionClass: 'dns.record.write', risk: 'medium', service: 'records.write', dslVisible: true, params: [
    { key: 'domain', label: 'workflow.param.domain', type: 'text', required: true, suggestSource: 'domainNames' },
    { key: 'name', label: 'workflow.param.name', type: 'text', required: true },
    { key: 'type', label: 'workflow.param.type', type: 'text', required: true },
    { key: 'value', label: 'workflow.param.value', type: 'text', required: true },
    { key: 'ttl', label: 'workflow.param.ttl', type: 'number', required: false },
  ] },
  { name: 'dns.record.update', label: 'workflow.action.dns_record_update', description: 'workflow.actionDesc.dns_record_update', actionClass: 'dns.record.write', risk: 'medium', service: 'records.write', dslVisible: true, params: [
    { key: 'domain', label: 'workflow.param.domain', type: 'text', required: true, suggestSource: 'domainNames' },
    { key: 'recordId', label: 'workflow.param.record_id', type: 'text', required: true, hint: 'workflow.paramHint.record_id', source: 'records', sourceParams: ['domain'] },
    { key: 'value', label: 'workflow.param.value', type: 'text', required: true },
  ] },
  { name: 'dns.record.delete', label: 'workflow.action.dns_record_delete', description: 'workflow.actionDesc.dns_record_delete', actionClass: 'dns.record.write', risk: 'high', service: 'records.write', dslVisible: false, params: [
    { key: 'domain', label: 'workflow.param.domain', type: 'text', required: true, suggestSource: 'domainNames' },
    { key: 'recordId', label: 'workflow.param.record_id', type: 'text', required: true, hint: 'workflow.paramHint.record_id', source: 'records', sourceParams: ['domain'] },
  ] },
  { name: 'dns.record.setStatus', label: 'workflow.action.dns_record_set_status', description: 'workflow.actionDesc.dns_record_set_status', actionClass: 'dns.record.write', risk: 'medium', service: 'records.write', dslVisible: true, params: [
    { key: 'domain', label: 'workflow.param.domain', type: 'text', required: true, suggestSource: 'domainNames' },
    { key: 'recordId', label: 'workflow.param.record_id', type: 'text', required: true, hint: 'workflow.paramHint.record_id', source: 'records', sourceParams: ['domain'] },
    { key: 'status', label: 'workflow.param.status', type: 'number', required: true },
  ] },
  { name: 'dns.record.batch', label: 'workflow.action.dns_record_batch', description: 'workflow.actionDesc.dns_record_batch', actionClass: 'dns.record.write', risk: 'high', service: 'records.write', dslVisible: false, params: [
    { key: 'domain', label: 'workflow.param.domain', type: 'text', required: true, suggestSource: 'domainNames' },
    { key: 'records', label: 'workflow.param.records', type: 'text', required: true },
  ] },
];

async function adapterFor(domain: ResolvedDomain) {
  return getAdapterFor(domain);
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value) throw new AuthorizationError(400, `缺少参数: ${key}`);
  return value;
}

/** TTL 必须是有限正整数；缺省或非法时回退默认值，避免把 NaN 传给适配器 */
export function optionalPositiveNumber(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

/**
 * 发布记录事件。
 *
 * 注意：事件带 `actor.source='workflow'`，总线默认**丢弃**这类事件（防自激，§7.2）。
 * 因此工作流自身的写入默认不会触发下游工作流 —— 这是设计取舍，不是漏发。
 * 只有显式开启 `allowSelfTrigger` 时这些事件才会投递，并由 depth 上限兜底。
 */
function publish(
  ctx: ActionContext,
  domain: ResolvedDomain,
  action: 'created' | 'updated' | 'deleted' | 'status_changed',
  record: { id: string; name: string; type: string; value?: string; oldValue?: string },
): void {
  emitRecordEvent({
    action,
    // 同一链路可追溯，且深度 +1 供总线做循环丢弃
    traceId: ctx.traceId,
    depth: ctx.depth,
    domain: { id: domain.id, name: domain.name, accountId: domain.account_id },
    record,
    actor: { userId: Number(ctx.principal.id) || undefined, source: 'workflow' },
  });
}

export const dnsRecordHandlers: Record<string, BrandedActionHandler> = {
  'dns.record.list': defineAction(async (ctx, args) => {
    const domain = await resolveTargetDomain(ctx, args);
    const adapter = await adapterFor(domain);
    const page = Number(args.page ?? 1);
    const pageSize = Math.min(Number(args.pageSize ?? 100), 100);
    const result = await adapter.getDomainRecords(page, pageSize, undefined, undefined, undefined, typeof args.type === 'string' ? args.type : undefined);
    return { total: result.total, records: result.list.map(toRecordDto) };
  }),

  'dns.record.get': defineAction(async (ctx, args) => {
    const domain = await resolveTargetDomain(ctx, args);
    const adapter = await adapterFor(domain);
    const record = await adapter.getDomainRecordInfo(requireString(args, 'recordId'));
    return record ? toRecordDto(record) : null;
  }),

  'dns.record.create': defineAction(async (ctx, args) => {
    const domain = await resolveTargetDomain(ctx, args, { write: true });
    const adapter = await adapterFor(domain);
    const name = requireString(args, 'name');
    const type = requireString(args, 'type');
    const value = requireString(args, 'value');
    // 线路不指定（undefined）→ 由适配器决定默认线路；硬编码 '0' 会把华为云等真实线路 ID 的提供商打挂
    const recordId = await adapter.addDomainRecord(name, type, value, undefined, optionalPositiveNumber(args.ttl, 600));
    if (!recordId) {
      const raw = adapter.getError();
      throw new UpstreamActionError(`创建记录失败${raw ? `：${raw}` : ''}`, isRetryableProviderError(raw));
    }
    publish(ctx, domain, 'created', { id: recordId, name, type, value });
    return { recordId };
  }),

  'dns.record.update': defineAction(async (ctx, args) => {
    const domain = await resolveTargetDomain(ctx, args, { write: true });
    const adapter = await adapterFor(domain);
    const recordId = requireString(args, 'recordId');
    const previous = await adapter.getDomainRecordInfo(recordId);
    if (!previous) throw new AuthorizationError(404, '记录不存在');
    const value = requireString(args, 'value');
    // 保留原记录的线路/TTL/MX/权重/备注：只改值，不能顺带重置其它字段（阿里云 update 默认 ttl=600）
    const ok = await adapter.updateDomainRecord(
      recordId,
      previous.Name,
      previous.Type,
      value,
      previous.Line,
      previous.TTL,
      previous.MX,
      previous.Weight,
      previous.Remark,
    );
    if (!ok) {
      const raw = adapter.getError();
      throw new UpstreamActionError(`更新记录失败${raw ? `：${raw}` : ''}`, isRetryableProviderError(raw));
    }
    publish(ctx, domain, 'updated', { id: recordId, name: previous.Name, type: previous.Type, value, oldValue: previous.Value });
    return { recordId, value };
  }),

  'dns.record.delete': defineAction(async (ctx, args) => {
    const domain = await resolveTargetDomain(ctx, args, { write: true });
    const adapter = await adapterFor(domain);
    const recordId = requireString(args, 'recordId');
    // 删除事件需要记录类型；读不到就跳过发布而不是伪造
    const previous = await adapter.getDomainRecordInfo(recordId).catch(() => null);
    const ok = await adapter.deleteDomainRecord(recordId);
    if (!ok) {
      const raw = adapter.getError();
      throw new UpstreamActionError(`删除记录失败${raw ? `：${raw}` : ''}`, isRetryableProviderError(raw));
    }
    if (previous) {
      publish(ctx, domain, 'deleted', {
        id: recordId,
        name: previous.Name,
        type: previous.Type,
        value: previous.Value,
      });
    }
    return { deleted: true };
  }),

  'dns.record.setStatus': defineAction(async (ctx, args) => {
    const domain = await resolveTargetDomain(ctx, args, { write: true });
    const adapter = await adapterFor(domain);
    const status = Number(args.status);
    if (status !== 0 && status !== 1) throw new AuthorizationError(400, 'status 只能是 0 或 1');
    const recordId = requireString(args, 'recordId');
    const previous = await adapter.getDomainRecordInfo(recordId).catch(() => null);
    const ok = await adapter.setDomainRecordStatus(recordId, status);
    if (!ok) {
      const raw = adapter.getError();
      throw new UpstreamActionError(`修改记录状态失败${raw ? `：${raw}` : ''}`, isRetryableProviderError(raw));
    }
    if (previous) {
      publish(ctx, domain, 'status_changed', {
        id: recordId,
        name: previous.Name,
        type: previous.Type,
        value: previous.Value,
      });
    }
    return { recordId, status };
  }),

  'dns.record.batch': defineAction(async (ctx, args) => {
    const domain = await resolveTargetDomain(ctx, args, { write: true });
    const adapter = await adapterFor(domain);
    const items = Array.isArray(args.records) ? args.records : [];
    if (items.length > MAX_BATCH_SIZE) {
      throw new AuthorizationError(422, `批量动作最多 ${MAX_BATCH_SIZE} 条`);
    }
    const results: Array<{ recordId?: string; ok: boolean; error?: string }> = [];
    for (const item of items as Array<Record<string, unknown>>) {
      // 逐条校验：空 name/type/value 不得进入适配器，否则会写入空记录或抛不可读错误
      const name = typeof item.name === 'string' ? item.name.trim() : '';
      const type = typeof item.type === 'string' ? item.type.trim() : '';
      const value = typeof item.value === 'string' ? item.value.trim() : '';
      if (!name || !type || !value) {
        results.push({ ok: false, error: 'name / type / value 均为必填' });
        continue;
      }
      try {
        const recordId = await adapter.addDomainRecord(
          name,
          type,
          value,
          undefined,
          optionalPositiveNumber(item.ttl, 600),
        );
        if (recordId) {
          publish(ctx, domain, 'created', { id: recordId, name, type, value });
        }
        results.push({ recordId: recordId ?? undefined, ok: Boolean(recordId) });
      } catch (error) {
        results.push({ ok: false, error: (error as Error).message });
      }
    }
    return { total: items.length, results };
  }),
};