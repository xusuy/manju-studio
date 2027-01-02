import { expect, it } from 'vitest';
import { CREDITS_LIMIT_BY_SPEC, creditsLimitForSpec, defaultScriptSpec } from '@manju/shared';

it('安全阀默认单集积分按剧本规格对应 90s=4000、65-70s=3000、120s=5000',()=>{
  expect(CREDITS_LIMIT_BY_SPEC).toEqual({70:3000,90:4000,120:5000});
  expect(creditsLimitForSpec(70)).toBe(3000);
  expect(creditsLimitForSpec(90)).toBe(4000);
  expect(creditsLimitForSpec(120)).toBe(5000);
  expect(creditsLimitForSpec(undefined)).toBe(4000);
});

it('未显式指定规格时第 1-3 集 90s、第 4 集起 65-70s',()=>{
  expect(defaultScriptSpec(1)).toBe(90);
  expect(defaultScriptSpec(3)).toBe(90);
  expect(defaultScriptSpec(4)).toBe(70);
  expect(defaultScriptSpec(11)).toBe(70);
  expect(defaultScriptSpec()).toBe(90);
  expect(creditsLimitForSpec(defaultScriptSpec(11))).toBe(3000);
});
