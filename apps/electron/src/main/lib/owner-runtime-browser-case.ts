import type { OwnerRuntimeAssertionTemplate } from './owner-runtime-assertion-templates'

export const BROWSER_CASE_PREFIX = 'browser:case:'
export const BROWSER_CASE_MAX_CHARS = 2000
export const OWNER_BROWSER_CASE_INVALID = 'Owner 浏览器用例格式无效：请提供控件 ID、可执行操作和预期结果'

type BrowserCaseStep =
  | ['set' | 'eq' | 'has', string, string]
  | ['click', string]
  | ['reload', 'failure']

export interface OwnerBrowserCase {
  id: string
  steps: BrowserCaseStep[]
  fixture?: { url: string; body: unknown }
}

const hasKeys = (value: unknown, expected: string[]): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key)))

function validFixture(value: unknown): value is NonNullable<OwnerBrowserCase['fixture']> {
  if (!hasKeys(value, ['url', 'body']) || typeof value.url !== 'string' || value.url.length > 256) return false
  try {
    const url = new URL(value.url)
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash
      && ![...url.searchParams.keys()].some(key => /key|token|pass|secret|auth/i.test(key))
  } catch { return false }
}

/** 冻结验证只接受 DOM 动作、字面值检查和本地模拟响应，不接受脚本、凭据或外部调用。 */
export function parseOwnerBrowserCase(command: string): OwnerBrowserCase {
  const invalid = () => new Error(OWNER_BROWSER_CASE_INVALID)
  if (!command.startsWith(BROWSER_CASE_PREFIX) || command.length > BROWSER_CASE_MAX_CHARS) throw invalid()
  let value: unknown
  try { value = JSON.parse(command.slice(BROWSER_CASE_PREFIX.length)) } catch { throw invalid() }
  if (!hasKeys(value, ['id', 'steps', 'fixture']) && !hasKeys(value, ['id', 'steps'])) throw invalid()
  if (typeof value.id !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(value.id)) throw invalid()
  const fixture = value.fixture
  if (Object.hasOwn(value, 'fixture') && !validFixture(fixture)) throw invalid()
  if (!Array.isArray(value.steps) || value.steps.length < 2 || value.steps.length > 24) throw invalid()
  const steps: BrowserCaseStep[] = []
  let acted = false, checked = false, reloaded = false
  for (const step of value.steps) {
    if (!Array.isArray(step)) throw invalid()
    const [action, target, expected] = step as unknown[]
    if (action === 'reload' && target === 'failure' && step.length === 2 && fixture && acted && checked && !reloaded) {
      steps.push(['reload', 'failure'])
      reloaded = true
      checked = false
      continue
    }
    if (typeof target !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(target)) throw invalid()
    if (action === 'click' && step.length === 2) {
      steps.push([action, target])
      acted = true
    } else if ((action === 'set' || action === 'eq' || action === 'has') && step.length === 3
      && typeof expected === 'string' && expected.length <= 160 && (action !== 'has' || expected.trim())) {
      steps.push([action, target, expected])
      if (action === 'set') acted = true
      else if (acted) checked = true
    } else throw invalid()
  }
  if (!checked || !['eq', 'has'].includes(steps.at(-1)![0])) throw invalid()
  return { id: value.id, steps, ...(validFixture(fixture) ? { fixture: { ...fixture, url: new URL(fixture.url).href } } : {}) }
}

export const OWNER_BROWSER_CASE_REQUEST_COUNT = '__gravitasVerificationRequests'

/** 由应用生成的脚本仅在无外网的验证分区中提供合成响应。 */
export function browserCaseFixtureScript(fixture: NonNullable<OwnerBrowserCase['fixture']>, fail: boolean): string {
  return `(() => {
    const fixture = ${JSON.stringify(fixture)};
    const NativeDate = Date;
    const epoch = new NativeDate('2026-01-15T05:00:00Z').getTime();
    class FixedDate extends NativeDate {
      constructor(...args) { super(...(args.length ? args : [epoch])); }
      static now() { return epoch; }
    }
    window.Date = FixedDate;
    const schedule = window.setTimeout.bind(window);
    window.setTimeout = (callback, delay, ...args) => schedule(callback, delay >= 10000 ? 25 : delay, ...args);
    let requests = 0;
    Object.defineProperty(window, ${JSON.stringify(OWNER_BROWSER_CASE_REQUEST_COUNT)}, { get: () => requests });
    window.fetch = async (input, options) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      const method = (options?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      if (url.href !== fixture.url || method !== 'GET') throw new TypeError('未命中离线模拟请求');
      requests += 1;
      if (${fail}) throw new TypeError('模拟网络不可用');
      return new Response(JSON.stringify(fixture.body), { headers: { 'Content-Type': 'application/json' } });
    };
  })()`
}

export function browserCaseStepsScript(steps: Exclude<BrowserCaseStep, ['reload', 'failure']>[]): string {
  return `(async () => {
    const steps = ${JSON.stringify(steps)};
    const normalized = value => value.trim().replace(/\\s+/g, ' ');
    const visible = element => !!element && element.getClientRects().length !== 0
      && getComputedStyle(element).visibility === 'visible';
    const observed = [];
    for (const [action, id, expected] of steps) {
      const element = document.getElementById(id);
      if (action === 'click' || action === 'set') {
        if (!visible(element) || element.disabled) return { passed: false, detail: '无法操作 #' + id };
        if (action === 'click') {
          if (!element.matches('button, input[type="button"], input[type="submit"], [role="button"]')) {
            return { passed: false, detail: '#' + id + ' 不是可点击的按钮' };
          }
          element.click();
        } else {
          const proto = element instanceof HTMLInputElement ? HTMLInputElement.prototype
            : element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
            : element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : null;
          if (!proto || element.readOnly || element.matches('input[type="file"], input[type="password"]')) {
            return { passed: false, detail: '#' + id + ' 不是可输入的控件' };
          }
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(element, expected);
          if (element.value !== expected) return { passed: false, detail: '#' + id + ' 未接受用例输入' };
          element.dispatchEvent(new Event('input', { bubbles: true }));
          element.dispatchEvent(new Event('change', { bubbles: true }));
        }
        continue;
      }
      let matched = false;
      for (let attempt = 0; attempt < 20; attempt++) {
        const output = document.getElementById(id);
        const actual = visible(output) ? normalized(output.innerText ?? '') : null;
        matched = actual !== null && (action === 'eq' ? actual === normalized(expected) : actual.includes(normalized(expected)));
        if (matched) break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      if (!matched) return { passed: false, detail: '#' + id + ' 未显示预期结果 ' + expected };
      observed.push('#' + id + ' ' + expected);
    }
    return { passed: true, detail: observed.join('；') };
  })()`
}

export function ownerBrowserCaseTemplate(descriptor: OwnerBrowserCase): OwnerRuntimeAssertionTemplate {
  return {
    id: `case.${descriptor.id}`, title: `交互用例 ${descriptor.id}`, intentKeywords: [],
    script: '', browserCase: descriptor,
  }
}
