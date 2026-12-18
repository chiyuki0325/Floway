import { useTranslation } from '../../i18n/translation';
import type { UpstreamConcurrencyOverviewRecord } from '@floway-dev/gateway-contracts';
import { EmptyStateLine, Panel } from '@floway-dev/web-ui';

export function ConcurrencyPanel({
  records,
}: {
  records: readonly UpstreamConcurrencyOverviewRecord[] | null;
}) {
  const { t } = useTranslation();
  return <Panel>
    <h2 className="text-base font-semibold">{t('monitoring.usage.concurrency.title')}</h2>
    {records === null || records.length === 0 ? <EmptyStateLine>{t('monitoring.usage.concurrency.empty')}</EmptyStateLine> : (
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="text-left">
            <th>{t('monitoring.usage.concurrency.hour')}</th>
            <th>{t('monitoring.usage.concurrency.upstream')}</th>
            <th>{t('monitoring.usage.concurrency.limit')}</th>
            <th>{t('monitoring.usage.concurrency.active')}</th>
            <th>{t('monitoring.usage.concurrency.queued')}</th>
          </tr></thead>
          <tbody>{records.map(record => <tr key={`${record.hour}-${record.upstream_id}`}>
            <td>{record.hour}</td>
            <td>{record.upstream_id}</td>
            <td>{record.limit}</td>
            <td>{record.active_average.toFixed(2)} / {record.active_max}</td>
            <td>{record.queued_average.toFixed(2)} / {record.queued_max}</td>
          </tr>)}</tbody>
        </table>
      </div>
    )}
  </Panel>;
}
