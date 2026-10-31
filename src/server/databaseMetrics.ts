import type { QueryMeasurement } from '../storage/queryMetrics.js';

export class DatabaseMetrics {
  private executions = 0;
  private failures = 0;
  private executionMs = 0;
  private preparationMs = 0;
  private maximumMs = 0;

  /**
   * Accumulate one measured database operation without retaining SQL or parameters.
   * @param measurement - Preparation or execution timing and failure status.
   * @returns Nothing.
   */
  record = (measurement: QueryMeasurement): void => {
    if (measurement.failed) this.failures++;
    if (measurement.operation === 'prepare') {
      this.preparationMs += measurement.elapsedMs;
      return;
    }
    this.executions++;
    this.executionMs += measurement.elapsedMs;
    this.maximumMs = Math.max(this.maximumMs, measurement.elapsedMs);
  };

  /**
   * Read aggregate preparation, execution, and failure metrics.
   * @returns Fresh dashboard metric records, with timings in milliseconds.
   */
  values() {
    return [
      { name: 'DB executions', value: this.executions },
      { name: 'DB failures', value: this.failures },
      { name: 'DB execution time', value: this.executionMs, unit: 'ms' },
      { name: 'DB preparation time', value: this.preparationMs, unit: 'ms' },
      { name: 'DB slowest execution', value: this.maximumMs, unit: 'ms' },
    ];
  }
}
