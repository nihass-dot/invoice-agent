/** Ends runs whose workflow is gone, so none stays "running" for ever (plan step 9). */
export type ReconcileReport = { checked: number; ended: number };

/**
 * A placeholder until task T7: the bridge cannot read the tables, and the database function that lists active runs
 * comes with that task. It checks nothing and says so.
 */
export async function reconcileOnce(): Promise<ReconcileReport> {
  return { checked: 0, ended: 0 };
}
