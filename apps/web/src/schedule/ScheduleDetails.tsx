import { formatNextRunAt, scheduleDescription, type IntervalTrigger } from './intervalSchedule';

export function ScheduleDetails({ trigger }: { trigger: IntervalTrigger }) {
  const nextRunAt = trigger?.status === 'enabled' ? trigger.nextRunAt : undefined;
  return (
    <>
      <p>{scheduleDescription(trigger)}</p>
      {nextRunAt && (
        <p>
          Next scheduled run <time dateTime={nextRunAt}>{formatNextRunAt(nextRunAt)}</time>
        </p>
      )}
    </>
  );
}
