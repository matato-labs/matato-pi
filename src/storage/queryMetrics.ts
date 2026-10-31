import type Database from 'better-sqlite3';

// One public execution; exec batches count once and prepare emits only on failure.
export type QueryMeasurement = {
  operation: 'run' | 'get' | 'all' | 'iterate' | 'exec' | 'pragma' | 'prepare';
  elapsedMs: number;
  failed: boolean;
};

/**
 * Receives one completed public query execution or failed preparation measurement.
 * @param measurement - Operation, active execution time, and failure status.
 * @returns Nothing; observation errors are ignored by the instrumentation.
 */
export type QueryObserver = (measurement: QueryMeasurement) => void;

type StatementArguments = Parameters<Database.Statement['run']>;
type IterationResult = ReturnType<ReturnType<Database.Statement['iterate']>['next']>;

class QueryTiming {
  private elapsedMs = 0;
  private failed = false;
  private finished = false;

  /**
   * Starts an accumulator for one public database operation.
   * @param operation - Operation label emitted with the measurement.
   * @param onQuery - Observer notified once on completion or failure.
   */
  constructor(
    private operation: QueryMeasurement['operation'],
    private onQuery: QueryObserver,
  ) {}

  /**
   * Accumulates active execution time and marks failures.
   * @param execute - Synchronous operation or iterator step to measure.
   * @returns The execution result unchanged.
   * @throws The original execution error after reporting the failed measurement.
   */
  measure<Result>(execute: () => Result): Result {
    const started = performance.now();

    try {
      return execute();
    } catch (error) {
      this.failed = true;

      throw error;
    } finally {
      this.elapsedMs += performance.now() - started;
      if (this.failed) this.finish();
    }
  }

  /**
   * Emits the accumulated measurement at most once, suppressing observer errors.
   * @returns Nothing.
   */
  finish(): void {
    if (this.finished) return;

    this.finished = true;

    try {
      this.onQuery({ operation: this.operation, elapsedMs: this.elapsedMs, failed: this.failed });
    } catch {
      // Diagnostics must not change query results, errors, or transaction outcomes.
    }
  }
}

function timed<Receiver, Arguments extends StatementArguments, Result>(
  execute: (this: Receiver, ...parameters: Arguments) => Result,
  operation: QueryMeasurement['operation'],
  onQuery: QueryObserver,
) {
  return function (this: Receiver, ...parameters: Arguments): Result {
    const timing = new QueryTiming(operation, onQuery);

    try {
      return timing.measure(() => execute.apply(this, parameters));
    } finally {
      timing.finish();
    }
  };
}

function timedStep<Receiver, Arguments extends StatementArguments, Result extends IterationResult>(
  execute: (this: Receiver, ...parameters: Arguments) => Result,
  timing: QueryTiming,
) {
  return function (this: Receiver, ...parameters: Arguments): Result {
    const result = timing.measure(() => execute.apply(this, parameters));

    if (result.done) timing.finish();

    return result;
  };
}

function timedIterator<Receiver, Arguments extends StatementArguments, Row>(
  iterate: (this: Receiver, ...parameters: Arguments) => IterableIterator<Row>,
  onQuery: QueryObserver,
) {
  return function (this: Receiver, ...parameters: Arguments): IterableIterator<Row> {
    // Emit once on completion, explicit return, or failure, never for consumer idle time.
    const timing = new QueryTiming('iterate', onQuery);
    const iterator = timing.measure(() => iterate.apply(this, parameters));
    iterator.next = timedStep(iterator.next, timing);
    if (iterator.return) iterator.return = timedStep(iterator.return, timing);
    if (iterator.throw) iterator.throw = timedStep(iterator.throw, timing);

    return iterator;
  };
}

function observedPrepare(prepare: Database.Database['prepare'], onQuery: QueryObserver) {
  // The proxy retains prepare's generic binding/row signature and the native statement identity.
  return new Proxy(prepare, {
    apply(
      target: Database.Database['prepare'],
      receiver: Database.Database,
      parameters: Parameters<Database.Database['prepare']>,
    ) {
      // Successful preparation is not an execution; only compilation failures emit here.
      const statement = new QueryTiming('prepare', onQuery).measure(() =>
        target.apply(receiver, parameters),
      );

      statement.run = timed(statement.run, 'run', onQuery);
      statement.get = timed(statement.get, 'get', onQuery);
      statement.all = timed(statement.all, 'all', onQuery);
      statement.iterate = timedIterator(statement.iterate, onQuery);

      return statement;
    },
  });
}

/**
 * Instruments public SQLite executions without changing their results or errors.
 * @param sqlite - Connection whose methods are replaced in place.
 * @param onQuery - Observer; its errors do not affect database operations.
 * @returns Nothing. Iterators report on completion, explicit return, or failure.
 */
export function observeQueries(sqlite: Database.Database, onQuery: QueryObserver): void {
  // shortcut: private transaction controls are excluded; use native profiling if the driver adds it.
  sqlite.prepare = observedPrepare(sqlite.prepare, onQuery);
  sqlite.exec = timed(sqlite.exec, 'exec', onQuery);
  sqlite.pragma = timed(sqlite.pragma, 'pragma', onQuery);
}
