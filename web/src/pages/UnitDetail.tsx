import { Fragment, useState } from 'react';
import { Link, useParams } from 'react-router';
import type { ApiProblem } from '../api/client';
import { useOccupancy, useProperty, useUnit } from '../api/queries';
import { Availability } from '../components/Availability';
import { CapacityMeter } from '../components/CapacityMeter';
import { RestrictionDialog, type SpaceCareSelection } from '../components/RestrictionDialogs';
import { Badge, Button, EmptyState, Loading, Panel, ProblemNotice, Table, Td, Th } from '../components/ui';
import { plural } from '../lib/format';
import { PageHeader } from '../shell/PageHeader';

const KIND = { studio: 'Studio', bedroom: 'Bedroom' } as const;

export function UnitDetailPage() {
  const [care, setCare] = useState<SpaceCareSelection | null>(null);
  const { unitCode = '' } = useParams();
  const unit = useUnit(unitCode);
  const occupancy = useOccupancy(unitCode);
  const property = useProperty(unit.data?.propertyCode ?? '');
  const error = (unit.error ?? occupancy.error) as ApiProblem | null;

  if (error) {
    return (
      <>
        <PageHeader title={error.code === 'NOT_FOUND' ? 'Unit not found' : `Unit ${unitCode}`} crumbs={[{ to: '/properties', label: 'Properties' }]} />
        <ProblemNotice problem={error} action={<Link to="/properties" className="lt-link">Back to properties</Link>} />
      </>
    );
  }
  if (!unit.data) return <Loading label="Loading unit" />;

  const u = unit.data;
  const occByRoom = new Map((occupancy.data ?? []).map(o => [o.roomCode, o.occupants]));
  const beds = u.rooms.reduce((n, r) => n + r.bedSpaces.length, 0);
  const summary =
    `${u.occupants} of ${plural(u.capacity, 'place')} taken in ${plural(u.rooms.length, 'room')}` +
    (beds ? ` with ${plural(beds, 'bed space')}.` : '.');

  return (
    <>
      <PageHeader
        title={`Unit ${u.unitCode}`}
        crumbs={[
          { to: '/properties', label: 'Properties' },
          { to: `/properties/${encodeURIComponent(u.propertyCode)}`, label: property.data?.propertyName ?? u.propertyCode },
        ]}
        summary={summary}
        actions={u.availability === 'restricted' ? <Badge>Restricted</Badge> : undefined}
      />
      <Panel title="Rooms and bed spaces" flush>
        {u.rooms.length === 0 ? (
          <EmptyState title="This unit has no rooms" body="A unit takes stays once it has at least one room. Rooms appear here after they are added." />
        ) : (
          <Table caption={`Rooms and bed spaces of unit ${u.unitCode}`}>
            <thead>
              <tr>
                <Th className="w-[180px]">Room or bed space</Th>
                <Th className="w-[160px]">Code</Th>
                <Th className="w-[112px]">Kind</Th>
                <Th className="w-[136px]">Air conditioning</Th>
                <Th numeric className="w-[96px]">Capacity</Th>
                <Th className="pl-24">Taken</Th>
                <Th>Availability</Th>
                <Th>Actions</Th>
              </tr>
            </thead>
            <tbody>
              {u.rooms.map(r => {
                const taken = occByRoom.get(r.roomCode);
                const restricted = r.restrictionState === 'restricted';
                return (
                  <Fragment key={r.roomCode}>
                    <tr className="bg-plaster/60">
                      <Td className="font-strong">{r.roomLabel}</Td>
                      <Td className="whitespace-nowrap">{r.roomCode}</Td>
                      <Td>{KIND[r.roomKind]}</Td>
                      <Td>{r.hasAc ? 'Yes' : 'No'}</Td>
                      <Td numeric>{r.capacity}</Td>
                      <Td className="pl-24">
                        {taken === undefined ? (
                          <span className="text-ink-2">{occupancy.isPending ? 'Loading' : 'Not reported'}</span>
                        ) : (
                          <span className="inline-flex items-center gap-12">
                            <CapacityMeter capacity={r.capacity} occupants={taken} restricted={restricted} />
                            <span className="tabular-nums text-ink-2">
                              {taken} of {r.capacity}
                            </span>
                          </span>
                        )}
                      </Td>
                      <Td>{restricted ? <Badge>Restricted</Badge> : null}</Td>
                      <Td><Button size="sm" aria-label={`${restricted ? 'Clear restriction for' : 'Restrict'} ${r.roomLabel}`} onClick={() => setCare({space:{kind:'room',roomCode:r.roomCode},roomCode:r.roomCode,label:r.roomLabel,kind:restricted?'clear':'restrict'})}>{restricted?'Clear restriction':'Restrict'}</Button></Td>
                    </tr>
                    {r.bedSpaces.map(b => (
                      <tr key={b.spaceCode}>
                        <Td className="pl-32">{b.spaceLabel}</Td>
                        <Td className="whitespace-nowrap text-ink-2">{b.spaceCode}</Td>
                        <Td />
                        <Td />
                        <Td numeric />
                        <Td />
                        <Td>
                          <Availability value={b.availability} />
                          {restricted && b.restrictionState === 'clear' ? <p className="text-xs text-ink-2">Room restricted</p> : null}
                        </Td>
                        <Td><Button size="sm" aria-label={`${b.restrictionState==='restricted'?'Clear restriction for':'Restrict'} ${b.spaceLabel}`} onClick={() => setCare({space:{kind:'bed',spaceCode:b.spaceCode},roomCode:r.roomCode,label:b.spaceLabel,kind:b.restrictionState==='restricted'?'clear':'restrict'})}>{b.restrictionState==='restricted'?'Clear restriction':'Restrict'}</Button></Td>
                      </tr>
                    ))}
                  </Fragment>
                );
              })}
            </tbody>
          </Table>
        )}
      </Panel>
      <p className="mt-12 max-w-[72ch] text-sm text-ink-2">
        Taken counts current stays on the room or one of its beds. A stay on the whole unit is counted in the unit total only.
      </p>
      {care ? <RestrictionDialog selection={care} unitCode={u.unitCode} close={()=>setCare(null)} /> : null}
    </>
  );
}
