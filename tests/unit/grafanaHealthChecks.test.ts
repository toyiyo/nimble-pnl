import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { beforeAll, describe, it, expect } from 'vitest';

// The files in this directory define the Grafana check, SLO and alert
// for each feature. A person applies them. These tests keep the values.

const FEATURES = [
  { name: 'punch-reminders', probes: 2, frequency: 60_000, expr: 'max(probe_success{job="punch-reminders-health"})' },
  // One run each 5 minutes keeps the two checks together inside the free allowance.
  {
    name: 'auto-bank-transfers', probes: 1, frequency: 300_000,
    expr: 'max(last_over_time(probe_success{job="auto-bank-transfers-health"}[10m]))',
  },
];
const dirOf = (name: string) => path.resolve(__dirname, '../../ops/grafana', name);
const runsIn31Days = ({ probes, frequency }: { probes: number; frequency: number }) => (31 * 24 * 60 * 60 * 1000 * probes) / frequency;

type Check = {
  apiVersion: string;
  kind: string;
  spec: {
    job: string;
    target: string;
    enabled: boolean;
    frequency: number;
    timeout: number;
    probes: string[];
    alertSensitivity: string;
    settings: { http: { method: string; validStatusCodes: number[] } };
  };
};

type Metric = { prometheusMetric: string };
type Slo = {
  apiVersion: string;
  kind: string;
  spec: {
    query: { type: string; ratio: { successMetric: Metric; totalMetric: Metric } };
    objectives: { value: number; window: string }[];
    destinationDatasource: { uid: string };
    alerting?: unknown;
  };
};

type Expression = {
  datasourceUID?: string;
  source?: boolean;
  model: {
    expr?: string;
    type?: string;
    expression?: string;
    conditions?: { evaluator: { type: string; params: number[] } }[];
  };
};
type Alert = {
  apiVersion: string;
  kind: string;
  spec: {
    for: string;
    noDataState: string;
    execErrState: string;
    trigger: { interval: string };
    notificationSettings: { type: string; receiver: string };
    expressions: Record<string, Expression>;
  };
};

it('all checks together stay inside the free allowance', () => {
  expect(FEATURES.reduce((sum, feature) => sum + runsIn31Days(feature), 0)).toBeLessThan(100_000);
});

describe.each(FEATURES)('Grafana definitions for $name', ({ name: feature, probes, frequency, expr }) => {
  const DIR = dirOf(feature);
  const JOB = `${feature}-health`;
  const read = (name: string) => readFileSync(path.join(DIR, name), 'utf8');

  let check: Check;
  let slo: Slo;
  let alert: Alert;

  beforeAll(() => {
    check = JSON.parse(read('check.json')) as Check;
    slo = parse(read('slo.yaml')) as Slo;
    alert = parse(read('alert.yaml')) as Alert;
  });

  it('checks the health endpoint of the feature', () => {
    expect(check.kind).toBe('Check');
    expect(check.spec.job).toBe(JOB);
    expect(check.spec.enabled).toBe(true);
    expect(check.spec.target).toMatch(new RegExp(`^https://.+/functions/v1/${JOB}$`));
    expect(check.spec.settings.http.method).toBe('GET');
  });

  it('passes only for status 200', () => {
    expect(check.spec.settings.http.validStatusCodes).toEqual([200]);
  });

  it('runs at its interval from its probes', () => {
    expect(check.spec.frequency).toBe(frequency);
    expect(check.spec.timeout).toBeLessThan(check.spec.frequency);
    expect(new Set(check.spec.probes).size).toBe(probes);
    // The one alert is the Grafana rule. The check makes no more alerts.
    expect(check.spec.alertSensitivity).toBe('none');
  });

  it('has an SLO of 99% of checks in 28 days, with no SLO alerts', () => {
    expect(slo.kind).toBe('SLO');
    expect(slo.spec.objectives).toEqual([{ value: 0.99, window: '28d' }]);
    expect(slo.spec.query.type).toBe('ratio');
    expect(slo.spec.query.ratio.successMetric.prometheusMetric).toBe(`probe_all_success_sum{job="${JOB}"}`);
    expect(slo.spec.query.ratio.totalMetric.prometheusMetric).toBe(`probe_all_success_count{job="${JOB}"}`);
    expect(slo.spec.destinationDatasource.uid).toBe('grafanacloud-prom');
    expect(slo.spec.alerting).toBeUndefined();
  });

  it('has one alert that fires after 10 minutes of failure of all probes', () => {
    expect(alert.kind).toBe('AlertRule');
    expect(alert.spec.for).toBe('10m');
    expect(alert.spec.trigger.interval).toBe('1m');

    const { A, B, C } = alert.spec.expressions;
    expect(A.datasourceUID).toBe('grafanacloud-prom');
    // The value is 0 only when each probe fails.
    expect(A.model.expr).toBe(expr);
    expect(B.model).toMatchObject({ type: 'reduce', expression: 'A' });
    expect(C.source).toBe(true);
    expect(C.model).toMatchObject({ type: 'threshold', expression: 'B' });
    expect(C.model.conditions?.[0].evaluator).toEqual({ type: 'lt', params: [1] });
  });

  it('treats no data and a query error as a failure', () => {
    expect(alert.spec.noDataState).toBe('Alerting');
    expect(alert.spec.execErrState).toBe('Alerting');
  });

  it('sends the alert to the existing contact point', () => {
    expect(alert.spec.notificationSettings).toEqual({
      type: 'SimplifiedRouting',
      receiver: 'grafana-default-email',
    });
  });

  it('holds no token and no email address in any file', () => {
    const files = readdirSync(DIR);
    expect(files.sort()).toEqual(['README.md', 'alert.yaml', 'check.json', 'slo.yaml']);
    for (const file of files) {
      const text = read(file);
      // Grafana tokens, JSON web tokens, secret keys and email addresses.
      expect(text, file).not.toMatch(/\bglc_[A-Za-z0-9+/=_-]{8,}|\bglsa_[A-Za-z0-9_]{8,}/);
      expect(text, file).not.toMatch(/\beyJ[A-Za-z0-9_-]{10,}|\b(sk|sbp|sb_secret)_[A-Za-z0-9_]{8,}/);
      expect(text, file).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    }
  });
});
