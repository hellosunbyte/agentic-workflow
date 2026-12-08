import { describe, expect, it } from 'vitest';
import { geminiRuntimeModel, normalizeModelChoice, supportsModelEffort } from './models';

describe('Model choices', () => {
  it('normalizes saved Gemini effort slugs and lets an explicit effort override the suffix', () => {
    expect(normalizeModelChoice({ provider: 'gemini', model: 'gemini-4-hydrogen-high' })).toEqual({
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      effort: 'high',
    });
    expect(
      normalizeModelChoice({ provider: 'gemini', model: 'gemini-4-carbon-high', effort: 'low' }),
    ).toEqual({
      provider: 'gemini',
      model: 'gemini-4-carbon',
      effort: 'low',
    });
    expect(normalizeModelChoice({ provider: 'gemini', model: 'my-model-high' })).toEqual({
      provider: 'gemini',
      model: 'my-model-high',
    });
  });

  it('resolves catalog defaults, explicit efforts, legacy choices and custom runtime IDs', () => {
    expect(geminiRuntimeModel('gemini-4-hydrogen', 'medium')).toBe('gemini-4-hydrogen-medium');
    expect(geminiRuntimeModel('gemini-3.8-flash')).toBe('gemini-3.8-flash-medium');
    expect(geminiRuntimeModel('gemini-4-hydrogen-xhigh')).toBe('gemini-4-hydrogen-xhigh');
    expect(geminiRuntimeModel('gemini-pro-orchestrator')).toBe('gemini-pro-orchestrator');
    expect(geminiRuntimeModel('my-model')).toBe('my-model');
    expect(geminiRuntimeModel()).toBeUndefined();
  });

  it('rejects unsupported preset efforts while retaining custom model support', () => {
    expect(supportsModelEffort({ provider: 'gemini', model: 'gemini-4-argon', effort: 'low' })).toBe(false);
    expect(supportsModelEffort({ provider: 'gemini', model: 'gemini-4-argon', effort: 'high' })).toBe(true);
    expect(
      supportsModelEffort({ provider: 'gemini', model: 'gemini-pro-orchestrator', effort: 'high' }),
    ).toBe(false);
    expect(supportsModelEffort({ provider: 'mock', model: 'mock', effort: 'high' })).toBe(false);
    expect(supportsModelEffort({ provider: 'claude', model: '', effort: 'high' })).toBe(false);
    expect(supportsModelEffort({ provider: 'claude', model: 'my-model', effort: 'high' })).toBe(true);
  });
});
