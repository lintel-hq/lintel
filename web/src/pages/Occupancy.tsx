import { useQueries } from '@tanstack/react-query';
import { Fragment } from 'react';
import { Link, useSearchParams } from 'react-router';
import type { ApiProblem } from '../api/client';
import { fetchOccupancy, keys, useProperties, useUnits } from '../api/queries';
import { CapacityMeter } from '../components/CapacityMeter';
import { Badge, Button, EmptyState, Loading, Panel, ProblemNotice, Select, Table, Td, Th } from '../components/ui';
import { downloadCsv } from '../lib/csv';
import { plural } from '../lib/format';
import { PageHeader } from '../shell/PageHeader';

export function OccupancyPage() {
  const [params, setParams] = useSearchParams();
  const properties = useProperties();
  const selected = params.get('property') ?? properties.data?.[0]?.propertyCode;
  const units = useUnits(selected);
  const rows = useQueries({
    queries: (units.data ?? []).map(u => ({ queryKey: keys.occupancy(u.unitCode), queryFn: () => fetchOccupancy(u.unitCode) })),
  });
  const error = (properties.error ?? units.error ?? rows.find(r => r.error)?.error ?? null) as ApiProblem | null;
  const loaded = units.data && rows.every(r => r.data);
  const all = loaded ? rows.flatMap(r => r.data ?? []) : [];
  const capacity = all.reduce((n, o) => n + o.capacity, 0);
  const occupants = all.reduce((n, o) => n + o.occupants, 0);
  const full = all.filter(o => o.restrictionState === 'clear' && o.occupants >= o.capacity).length;
  const restricted = all.filter(o => o.restrictionState === 'restricted').length;
  const property = properties.data?.find(p => p.propertyCode === selected);

  const summary = loaded
    ? `${occupants} of ${plural(capacity, 'room place')} taken. ${plural(full, 'room is', 'rooms are')} full` +
      (restricted ? `, ${plural(restricted, 'room is', 'rooms are')} restricted.` : '.')
    : undefined;

  return (
    <>
      <PageHeader
        title="Room occupancy"
        summary={summary}
        actions={
          <>
            {properties.data && properties.data.length > 1 ? (
              <Select
                label="Property"
                hideLabel
                value={selected ?? ''}
                onChange={v => setParams({ property: v })}
                options={properties.data.map(p => ({ value: p.propertyCode, label: p.propertyName }))}
              />
            ) : property ? (
              <Link to={`/properties/${encodeURIComponent(property.propertyCode)}`} className="lt-link">
                {property.propertyName}
              </Link>
            ) : null}
            {loaded && all.length > 0 ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() =>
                  downloadCsv(
                    `lintel-occupancy-${selected ?? 'all'}.csv`,
                    ['Unit Code', 'Room Code', 'Capacity', 'Occupants', 'Restriction'],
                    all.map(o => [o.unitCode, o.roomCode, o.capacity, o.occupants, o.restrictionState]),
                  )
                }
              >
                Export CSV
              </Button>
            ) : null}
          </>
        }
      />
      {error ? <ProblemNotice problem={error} /> : null}
      {!error && !loaded ? <Loading label="Loading occupancy" /> : null}
      {properties.data && properties.data.length === 0 ? (
        <Panel flush>
          <EmptyState title="No properties in your access" body="Occupancy appears once your account holds a property grant. Ask an administrator for one." />
        </Panel>
      ) : null}
      {loaded && units.data ? (
        <Panel flush>
          <Table caption="Current occupancy by room">
            <thead>
              <tr>
                <Th className="w-[136px]">Unit</Th>
                <Th className="w-[176px]">Room</Th>
                <Th numeric className="w-[104px]">Capacity</Th>
                <Th numeric className="w-[104px]">Occupants</Th>
                <Th className="w-[280px] pl-24">Places</Th>
                <Th>Restriction</Th>
              </tr>
            </thead>
            <tbody>
              {units.data.map((u, i) => {
                const list = rows[i]?.data ?? [];
                return (
                  <Fragment key={u.unitCode}>
                    {list.length === 0 ? (
                      <tr>
                        <Td className="whitespace-nowrap">
                          <Link to={`/units/${encodeURIComponent(u.unitCode)}`} className="lt-link">
                            {u.unitCode}
                          </Link>
                        </Td>
                        <Td colSpan={5} className="text-ink-2">
                          No rooms in this unit
                        </Td>
                      </tr>
                    ) : (
                      list.map((o, j) => (
                        <tr key={o.roomCode}>
                          {j === 0 ? (
                            <Td rowSpan={list.length} className="whitespace-nowrap align-top">
                              <Link to={`/units/${encodeURIComponent(u.unitCode)}`} className="lt-link">
                                {u.unitCode}
                              </Link>
                            </Td>
                          ) : null}
                          <Td className="whitespace-nowrap">{o.roomCode}</Td>
                          <Td numeric>{o.capacity}</Td>
                          <Td numeric>{o.occupants}</Td>
                          <Td className="pl-24">
                            <CapacityMeter capacity={o.capacity} occupants={o.occupants} restricted={o.restrictionState === 'restricted'} />
                          </Td>
                          <Td>{o.restrictionState === 'restricted' ? <Badge>Restricted</Badge> : <span className="text-ink-2">Clear</span>}</Td>
                        </tr>
                      ))
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </Table>
        </Panel>
      ) : null}
      <p className="mt-12 max-w-[72ch] text-sm text-ink-2">
        Occupants are current stays on a room or one of its beds. A stay on a whole unit belongs to no room and is not counted here.
      </p>
    </>
  );
}
