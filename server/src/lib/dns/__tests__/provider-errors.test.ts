import { describe, expect, it } from 'vitest';
import { classifyProviderError, describeProviderError, isRetryableProviderError } from '../provider-errors';

/**
 * 厂商错误的归类。
 *
 * 这条链路的意义：厂商只回一个码（阿里云 RecordValueInvalid、Cloudflare 9003），
 * 前端原本只能把「记录的值不正确」原样显示出来，用户无法判断自己错在哪。
 */
describe('describeProviderError', () => {
  it('值不合法时按记录类型给出具体检查点', () => {
    const r = describeProviderError('InvalidParameter.RecordValueInvalid', { recordType: 'TXT', value: 'a'.repeat(300) });
    expect(r.kind).toBe('value');
    expect(r.hint).toContain('255');
  });

  it('SRV 填 IP 时指出必须是主机名', () => {
    const r = describeProviderError('记录的值不正确', { recordType: 'SRV', value: '10 5 5060 1.2.3.4' });
    expect(r.hint).toContain('主机名');
  });

  it('CNAME 带尾点时提示去掉', () => {
    const r = describeProviderError('9003', { recordType: 'CNAME', value: 'target.example.com.' });
    expect(r.hint).toContain('结尾的点');
  });

  it('重复记录单独归类', () => {
    const r = describeProviderError('DomainRecordDuplicate');
    expect(r.kind).toBe('conflict');
    expect(r.msg).toContain('已存在');
    expect(r.hint).toContain('删除');
  });

  it('凭据问题提示检查 AccessKey', () => {
    const r = describeProviderError('InvalidAccessKeyId.NotFound');
    expect(r.kind).toBe('auth');
    expect(r.hint).toContain('AccessKey');
  });

  it('限流单独归类', () => {
    const r = describeProviderError('Throttling.User');
    expect(r.kind).toBe('rate');
  });

  it('无法归类时不在响应里暴露厂商原文', () => {
    const r = describeProviderError('SomeUnknownCode: requestId=abc host=internal.example');
    expect(r.kind).toBe('unknown');
    // 厂商原文（RequestId / 内部端点 / 鉴权细节）只进服务端日志，不能出现在面向用户的提示里
    expect(r.hint).not.toContain('SomeUnknownCode');
    expect(r.hint).not.toContain('requestId');
    expect(r.hint).toContain('管理员');
  });

  it('厂商没给原因时也不返回空提示', () => {
    const r = describeProviderError(undefined);
    expect(r.msg).toBeTruthy();
    expect(r.hint).toBeTruthy();
  });

  it('重试分类：永久错误不重试，限流/未知可重试', () => {
    expect(classifyProviderError('InvalidAccessKeyId.NotFound')).toBe('auth');
    expect(classifyProviderError('InvalidParameter.RecordValueInvalid')).toBe('value');
    expect(classifyProviderError('DomainRecordDuplicate')).toBe('conflict');
    expect(isRetryableProviderError('InvalidAccessKeyId.NotFound')).toBe(false);
    expect(isRetryableProviderError('InvalidParameter.RecordValueInvalid')).toBe(false);
    expect(isRetryableProviderError('DomainRecordDuplicate')).toBe(false);
    expect(isRetryableProviderError('Throttling.User')).toBe(true);
    expect(isRetryableProviderError('upstream timeout')).toBe(true);
    expect(isRetryableProviderError('HTTP 503 Service Unavailable')).toBe(true);
    expect(isRetryableProviderError('SomeUnknownCode')).toBe(false);
  });
});
