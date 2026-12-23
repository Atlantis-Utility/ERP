/**
 * Apify, with the spending limit treated as a feature rather than an accident.
 *
 * The account is on the free plan: $5 of credit a month, hard-stopped by
 * Apify itself. A scraper that runs daily can exhaust that in a week and then
 * fail silently for three, so every run here asks Apify what has already been
 * spent this cycle and refuses to start if it would go past our own, lower
 * ceiling. Apify's own number is the one we trust - a local ledger drifts the
 * first time a run is retried or a job is cancelled mid-flight.
 */

const API = "https://api.apify.com/v2";

/**
 * Our ceiling, under Apify's $5.
 *
 * The gap is deliberate: a run is charged per result as it goes, so a job
 * started at $4.95 can still overshoot. Stopping at $4.25 leaves room for one
 * run's worth of overshoot without ever hitting the wall, because hitting the
 * wall is what makes the failure silent.
 */
const BUDGET_USD = 4.25;

export function isApifyConfigured(): boolean {
  return Boolean(process.env.APIFY_KEY);
}

function headers(): Record<string, string> {
  return {
    Authorization: `Bearer ${process.env.APIFY_KEY}`,
    "Content-Type": "application/json",
  };
}

export interface Budget {
  spentUsd: number;
  ceilingUsd: number;
  remainingUsd: number;
  cycleEndsAt: string | null;
}

/** What Apify says we have spent this billing cycle. */
export async function budget(): Promise<Budget> {
  const res = await fetch(`${API}/users/me/limits`, { headers: headers() });
  if (!res.ok) throw new Error(`Apify limits read failed: ${res.status}`);
  const j = (await res.json()) as {
    data?: {
      current?: { monthlyUsageUsd?: number };
      monthlyUsageCycle?: { endAt?: string };
    };
  };
  const spentUsd = j.data?.current?.monthlyUsageUsd ?? 0;
  return {
    spentUsd,
    ceilingUsd: BUDGET_USD,
    remainingUsd: Math.max(0, BUDGET_USD - spentUsd),
    cycleEndsAt: j.data?.monthlyUsageCycle?.endAt ?? null,
  };
}

export class BudgetSpent extends Error {
  constructor(public readonly state: Budget) {
    super(
      `Apify budget spent: $${state.spentUsd.toFixed(2)} of $${state.ceilingUsd.toFixed(2)}` +
        (state.cycleEndsAt ? `, resets ${state.cycleEndsAt.slice(0, 10)}` : ""),
    );
    this.name = "BudgetSpent";
  }
}

/**
 * Run an actor and wait for its results.
 *
 * `maxItems` is passed to Apify rather than applied to the response, because
 * on a pay-per-result actor it is the difference between being charged for
 * what we asked for and being charged for everything the actor felt like
 * finding. Trimming afterwards costs the same as not trimming.
 */
export async function runActor<T = Record<string, unknown>>(
  actorId: string,
  input: Record<string, unknown>,
  opts: { maxItems: number; timeoutSecs?: number } = { maxItems: 50 },
): Promise<T[]> {
  if (!isApifyConfigured()) throw new Error("APIFY_KEY is not set");

  const state = await budget();
  if (state.remainingUsd <= 0) throw new BudgetSpent(state);

  const url =
    `${API}/acts/${actorId.replace("/", "~")}/run-sync-get-dataset-items` +
    `?maxItems=${opts.maxItems}&timeout=${opts.timeoutSecs ?? 180}`;

  const res = await fetch(url, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify(input),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Apify ${actorId} failed: ${res.status} ${body.slice(0, 200)}`);
  }
  const items = (await res.json()) as T[];
  return Array.isArray(items) ? items : [];
}

/**
 * Start an actor and walk away.
 *
 * `run-sync-get-dataset-items` has a hard 300-second ceiling that the
 * `timeout` parameter does not raise - a slow actor returns 408 and we are
 * billed for the work anyway. For anything that cannot reliably finish in
 * five minutes, start it here and read the dataset on a later run.
 */
export async function startActor(
  actorId: string,
  input: Record<string, unknown>,
  opts: { maxItems: number },
): Promise<{ runId: string; datasetId: string }> {
  if (!isApifyConfigured()) throw new Error("APIFY_KEY is not set");

  const state = await budget();
  if (state.remainingUsd <= 0) throw new BudgetSpent(state);

  const res = await fetch(
    `${API}/acts/${actorId.replace("/", "~")}/runs?maxItems=${opts.maxItems}`,
    { method: "POST", headers: headers(), body: JSON.stringify(input) },
  );
  if (!res.ok) {
    throw new Error(`Apify ${actorId} would not start: ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
  const j = (await res.json()) as { data?: { id?: string; defaultDatasetId?: string } };
  if (!j.data?.id || !j.data?.defaultDatasetId) {
    throw new Error(`Apify ${actorId} started without a run id`);
  }
  return { runId: j.data.id, datasetId: j.data.defaultDatasetId };
}

/** Where a started run got to, and what it produced if it is done. */
export async function collectRun<T = Record<string, unknown>>(
  runId: string,
  datasetId: string,
): Promise<{ status: string; items: T[] }> {
  const res = await fetch(`${API}/actor-runs/${runId}`, { headers: headers() });
  if (!res.ok) throw new Error(`Apify run read failed: ${res.status}`);
  const j = (await res.json()) as { data?: { status?: string } };
  const status = j.data?.status ?? "UNKNOWN";
  if (status === "RUNNING" || status === "READY") return { status, items: [] };

  const items = await fetch(`${API}/datasets/${datasetId}/items?clean=true`, {
    headers: headers(),
  });
  if (!items.ok) return { status, items: [] };
  const rows = (await items.json()) as T[];
  return { status, items: Array.isArray(rows) ? rows : [] };
}
