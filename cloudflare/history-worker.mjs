import fleet from '../data/fleet.json' with { type: 'json' };
import { collectPositions, collectSailingReports } from './history-sources.mjs';
import { pruneHistory, recordRun, writePositions, writeSailings } from './history-store.mjs';

const minute = 60_000;

async function runCollection(db, scheduledAt, collector, collect, write) {
  const run = { scheduledAt, collector, received: 0, eligible: 0, written: 0, status: 'ok', error: null };
  let failure;
  try {
    if (!collect) {
      run.status = 'disabled';
    } else {
      const { rows, received, errors } = await collect();
      run.received = received;
      run.eligible = rows.length;
      run.written = await write(rows);
      if (errors.length) {
        run.status = 'partial';
        run.error = errors.join(' | ');
      }
    }
  } catch (error) {
    run.status = 'failed';
    run.error = error.message;
    failure = error;
  }
  if (run.error) {
    run.error = run.error.slice(0, 500);
    console.warn('Coast Easy history', collector, run.status, run.error);
  }
  await recordRun(db, { ...run, finishedAt: Date.now() });
  if (failure) throw failure;
}

export default {
  // Scheduled-only Worker. Wrangler exposes its own local cron test endpoint.
  fetch() {
    return new Response(null, { status: 404 });
  },

  async scheduled(controller, env) {
    const { scheduledTime } = controller;
    const utcMinute = Math.floor(scheduledTime / minute);
    const retention = Number(env.HISTORY_RETENTION_DAYS ?? 30);
    if (!Number.isSafeInteger(retention) || retention < 1 || retention > 365) throw new Error('Invalid history retention');
    const db = env.HISTORY;
    const jobs = [
      runCollection(db, scheduledTime, 'positions', () => collectPositions(fleet),
        (rows) => writePositions(db, rows)),
      runCollection(db, scheduledTime, 'sailings',
        env.HISTORY_SAILINGS_AUTHORIZED === 'true' ? collectSailingReports : null,
        (rows) => writeSailings(db, rows)),
    ];
    if (utcMinute % 60 === 0) {
      jobs.push(runCollection(db, scheduledTime, 'retention', async () => {
        const deleted = await pruneHistory(db, scheduledTime - retention * 1440 * minute);
        return { rows: [], received: deleted, errors: [] };
      }, () => 0));
    }
    // Finish independent jobs even if one provider or write fails.
    const results = await Promise.allSettled(jobs);
    if (results.some(({ status }) => status === 'rejected')) throw new Error('Coast Easy history collection failed');
  },
};
