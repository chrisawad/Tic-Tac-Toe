// A rolling 31 UTC dates avoids relying on a particular account billing day.
// This is an admission cutoff. TURN traffic never passes through this Worker.
const day = 86_400_000;
export const budget = {
  warn: 600_000_000_000,
  stop: 800_000_000_000,
  refresh: 5 * 60_000,
  retry: 60_000,
};
const query = `query RelayBudget($id:String!, $start:Date!, $end:Date!) {
  viewer {
    accounts(filter: {accountTag: $id}) {
      turn: callsTurnUsageAdaptiveGroups(limit: 1, filter: {date_geq: $start, date_leq: $end}) { sum { egressBytes } }
      sfu: callsUsageAdaptiveGroups(limit: 1, filter: {date_geq: $start, date_leq: $end}) { sum { egressBytes } }
    }
  }
}`;

function egress(groups) {
  if (!Array.isArray(groups) || groups.length > 1) throw new Error('Invalid usage groups');
  if (!groups.length) return 0;
  const value = groups[0]?.sum?.egressBytes;
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid egress');
  return value;
}

async function readUsage(env, now) {
  const id = env.RELAY_ACCOUNT_ID;
  const token = env.RELAY_ANALYTICS_TOKEN;
  if (!id || !token) throw new Error('Missing analytics configuration');
  const date = time => new Date(time).toISOString().slice(0, 10);
  const response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    redirect: 'manual', signal: AbortSignal.timeout(4000),
    body: JSON.stringify({ query, variables: { id, start: date(now - 30 * day), end: date(now) } }),
  });
  if (!response.ok) throw new Error('Usage lookup failed');
  const { data, errors } = await response.json();
  const accounts = data?.viewer?.accounts;
  if ((errors && (!Array.isArray(errors) || errors.length)) ||
      !Array.isArray(accounts) || accounts.length !== 1) throw new Error('Incomplete usage data');
  return egress(accounts[0].turn) + egress(accounts[0].sfu);
}

// Owned by the same singleton Durable Object that reserves credentials. Only
// the aggregate and sample time persist. Requests cannot supply either value.
export class RelayBudget {
  constructor(sql, env) {
    this.sql = sql;
    this.env = env;
    sql.exec('CREATE TABLE IF NOT EXISTS relay_budget (id INTEGER PRIMARY KEY, checked INTEGER NOT NULL, bytes INTEGER)');
  }

  snapshot() {
    const [row] = this.sql.exec('SELECT checked, bytes FROM relay_budget WHERE id = 1');
    if (!row) return;
    const age = Date.now() - row.checked;
    if (age >= 0 && age < (row.bytes === null ? budget.retry : budget.refresh)) return row;
  }

  permits() {
    const sample = this.snapshot();
    return sample != null && sample.bytes !== null && sample.bytes < budget.stop;
  }

  async refresh(scheduled = false) {
    if (!scheduled && this.snapshot()) return;
    this.pending ??= this.sample().finally(() => { this.pending = undefined; });
    await this.pending;
  }

  async sample() {
    const now = Date.now();
    let bytes = null;
    try { bytes = await readUsage(this.env, now); }
    catch { console.error({ event: 'relay-analytics-unavailable' }); }
    this.sql.exec('INSERT OR REPLACE INTO relay_budget VALUES (1, ?, ?)', now, bytes);
    if (bytes === null) return;
    if (bytes >= budget.stop) console.error({ event: 'relay-budget-paused', bytes });
    else if (bytes >= budget.warn) console.warn({ event: 'relay-budget-warning', bytes });
  }
}
