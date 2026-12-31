# Grafana check, SLO and alert: punch reminders

Feature key: `punch_reminders`. Job label: `punch-reminders-health`.

| File | Content |
|------|---------|
| `check.json` | The Synthetic Monitoring check. You make it by hand. |
| `slo.yaml` | SLO: 99% of checks pass in 28 days. No SLO alerts. |
| `alert.yaml` | One alert: all probes fail for 10 minutes. |

Do the steps in this order: check, metric names, SLO, alert, alert proof.
Run the `gcx` commands from the root of the repository.

## 1. Check (by hand in the Grafana UI)

The owner makes the check. The Grafana connector can read it:
`gcx synthetic-monitoring checks list` and `get` work, but `create` needs a file.
The connector cannot give one.

**Warning:** get HTTP 200 from the target before you start. A check of an
endpoint that is not deployed fails immediately.

Go to **Testing & synthetics > Synthetics > Checks > Create new check**.
Select **API endpoint**, then **HTTP**. Enter these values in this order.
Keep the default value of each field that the table does not show.

| # | Field | Value |
|---|-------|-------|
| 1 | Enabled | on |
| 2 | Job name | `punch-reminders-health` |
| 3 | Target | `https://ncdujvdgqtaunuyigflp.supabase.co/functions/v1/punch-reminders-health` |
| 4 | Probe locations | `NorthVirginia`, `Oregon` |
| 5 | Frequency | 60 seconds |
| 6 | Timeout | 10 seconds |
| 7 | Request method | `GET` |
| 8 | Publish full set of metrics | off |
| 9 | Valid status codes | `200` only |
| 10 | Alerts of the check (per-check alerts, alert sensitivity) | none |

The target takes no token. Do not add authentication or headers.

## 2. Metric names

No probe series existed when we wrote these files. Wait 5 minutes after you
make the check. Then run these queries in Explore, data source
`grafanacloud-prom`:

```promql
probe_success{job="punch-reminders-health"}
probe_all_success_sum{job="punch-reminders-health"}
probe_all_success_count{job="punch-reminders-health"}
```

Each query must show one series for each probe. If a name is different, fix
`slo.yaml`, `alert.yaml` and the test before you continue.

## 3. SLO

```bash
gcx slo definitions push ops/grafana/punch-reminders/slo.yaml --dry-run
gcx slo definitions push ops/grafana/punch-reminders/slo.yaml
gcx slo definitions list
```

A second push of the same `spec.name` updates the same SLO.

## 4. Alert

The alert uses the contact point `grafana-default-email`. It exists on the
stack. Do not create a contact point.

First, create the folder. Its UID must be `punch-reminders`. Use the Grafana
MCP tool `create_folder` with title `punch-reminders` and uid
`punch-reminders`.

**Warning:** create the alert only after step 2 shows data. A rule with no
data fires after 10 minutes.

```bash
gcx resources push alertrules -p ops/grafana/punch-reminders/alert.yaml --omit-manager-fields
```

`--omit-manager-fields` lets you edit and delete the rule in the UI.

Rule behavior:

- The query gives 0 only when each probe fails. A failure in one probe region
  does not fire the alert. The SLO counts that failure.
- One successful check starts the 10 minutes again. The SLO counts
  failures that stop and start.
- No data: `Alerting`. A check that stops is a failure that we must see.
- Query error: `Alerting`. When the query fails, we do not know the health.
  A false alert costs less than a silent outage.

## 5. Alert proof

Do this one time, after step 4. It proves that an alert reaches the contact
point.

1. Make a second check with the values of step 1. Change two values only.
   Job name: `punch-reminders-health-proof`. Target:
   `https://httpbin.org/status/503`.
2. Wait until `probe_success{job="punch-reminders-health-proof"}` shows 0.
   Without this wait, the alert can fire for no data, and the proof is false.
3. Copy `alert.yaml` to a temporary file outside the repository. In the copy,
   set `metadata.name` to `punch-reminders-health-proof`, add `(proof)` to
   `spec.title`, and set the job in `expr` to the proof job.
4. Push the copy with the command of step 4.
5. Wait 12 minutes. Make sure that the notification arrives.
6. Delete the temporary rule and the temporary check.

```bash
gcx resources delete alertrules/punch-reminders-health-proof
```

## Read `health_percent` for the factory gate

The gate (`feature_gate`) takes `health_percent`, 0 to 100.
Run this instant query on `grafanacloud-prom` at the time `window_end` of the
report endpoint. Replace `24h` with `window_end` minus `window_start`.

```promql
100 * sum(increase(probe_all_success_sum{job="punch-reminders-health"}[24h]))
    / sum(increase(probe_all_success_count{job="punch-reminders-health"}[24h]))
```

No result is not 100. If the query shows no data, the check did not run.

A cloud session reads this value through the Grafana connector. The owner adds that connector to the
scheduled task. With no connector, the session does not write a value and the gate stays closed.
A cloud clone can be shallow. Before a gate command, run `git rev-parse --is-shallow-repository`. If it gives `true`, run `git fetch --unshallow origin`.

## Cost

Runs = probes x minutes. With 2 probes and one run each 60 seconds:

| Month | Runs |
|-------|------|
| 30 days | 86,400 |
| 31 days | 89,280 |

The free tier includes 100,000 API test executions each month
(<https://grafana.com/pricing/>). The check
`auto-bank-transfers-health` uses the rest: see [its cost table](../auto-bank-transfers/README.md#cost).
The alert proof adds less than 100 runs.

Metrics from the check can also count as usage. The rules depend on the date
of the account
(<https://grafana.com/docs/grafana-cloud/platform/pricing-and-usage/synthetic-monitoring.md>).
Look at the usage page after the first week.

If you change the frequency or the probe count, compute the runs again.

## Roll back

Do these steps in this order. The alert goes first, or it fires for no data.

1. Alert: `gcx resources delete alertrules/punch-reminders-health`
2. SLO: get the UUID with `gcx slo definitions list`. Then run
   `gcx slo definitions delete <UUID> --force`.
3. Check: in the UI, disable or delete `punch-reminders-health`.
4. Folder `punch-reminders`: delete it in the UI if it is empty.
