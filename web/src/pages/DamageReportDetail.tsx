import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { newIdempotencyKey } from '../api/client';
import { useDamageReport, useEvidence, useRepairs, useStaffDamageWrite, type StaffWrite } from '../api/damage-reports';
import type { DamageReport, Schemas } from '../api/types';
import { Button, Dialog, DialogContent, DialogActions, Form, Loading, Panel, ProblemNotice, QueryState, TextField, TextArea, Select, Money, useToasts } from '../components/ui';
import { repairPayload, transitionsFor } from '../lib/damage-reports';
import { evidenceFilename, evidenceToBlob } from '../lib/evidence';
import { PUBLIC_CODE, REPORT_STATUS } from '../lib/care';
import { formatDayOf, parsePesos } from '../lib/format';
import { PageHeader } from '../shell/PageHeader';

type Action = 'verify' | 'repairs' | Schemas['TransitionDamage']['status'];
const classifications = [{value:'normal_wear',label:'Normal wear'}, {value:'existing_damage',label:'Existing damage'}, {value:'tenant_caused',label:'Tenant-caused'}, {value:'undetermined',label:'Undetermined'}] as const;
const labels: Record<Action,string> = {verify:'Verify damage',repairs:'Record repair',FOR_REPAIR:'Mark for repair',REPAIRED:'Mark repaired',CLOSED:'Close report'};
function ActionForm({report, action, completed, close, setBusy}: {report: DamageReport; action: Action; completed: boolean; close():void; setBusy(value:boolean):void}) {
  const [classification,setClassification] = useState<Schemas['VerifyDamage']['classification']>('undetermined');
  const [tenancy,setTenancy] = useState(report.tenancyCode ?? '');
  const [inspection,setInspection] = useState(report.inspectionCode ?? '');
  const [baseline,setBaseline] = useState(report.baselineConditionCode ?? '');
  const [note,setNote] = useState('');
  const [cost,setCost] = useState('');
  const [date,setDate] = useState('');
  const [done,setDone] = useState('completed');
  const [error,setError] = useState('');
  const attempt = useRef<{body:string;key:string}|null>(null);
  const mutation = useStaffDamageWrite(report.reportCode);
  const toast = useToasts(s=>s.push);
  async function submit(e:FormEvent) {
    e.preventDefault(); if(mutation.isPending) return;
    let write: StaffWrite;
    if(action==='verify') {
      if ([tenancy,inspection,baseline].some(v=>v.trim() && !PUBLIC_CODE.test(v.trim()))) {setError('Enter valid public codes.');return;}
      if(classification==='existing_damage' && !baseline.trim()) {setError('Enter the baseline condition code for existing damage.');return;}
      if(classification==='tenant_caused' && !tenancy.trim()) {setError('Enter the tenancy code for tenant-caused damage.');return;}
      write={kind:'verify',body:{classification, ...(tenancy.trim()?{tenancyCode:tenancy.trim()}:{}), ...(inspection.trim()?{inspectionCode:inspection.trim()}:{}), ...(baseline.trim()?{baselineConditionCode:baseline.trim()}:{})}};
    } else if(action==='repairs') {
      const body=repairPayload(note,cost,done==='completed',date ? `${date}:00+08:00` : '');
      if(!body){setError('Enter the repair action, valid peso amount and completion date if completed.');return;}
      write={kind:'repairs',body};
    } else {
      if(action==='CLOSED'&&!completed&&!note.trim()){setError('Enter an authorized resolution note.');return;}
      write={kind:'transition',body:{status:action,...(action==='CLOSED'&&note.trim()?{resolutionNote:note.trim()}:{})}};
    }
    setError(''); const body=JSON.stringify(write);
    if(attempt.current?.body!==body) attempt.current={body,key:newIdempotencyKey()};
    setBusy(true);
    try {
      await mutation.mutateAsync({write,key:attempt.current.key});
      toast('Damage report updated',report.reportCode);
      close();
    } catch { /* The mutation error is displayed in the dialog. */ }
    finally { setBusy(false); }
  }
  return <DialogContent title={labels[action]} description={report.reportCode}>
    <Form onSubmit={submit} noValidate className="flex flex-col gap-12">
      {action==='verify'? <>
        <Select label="Classification" value={classification} options={classifications.map(c=>({...c}))} onChange={v=>setClassification(v as typeof classification)} disabled={mutation.isPending} fullWidth />
        <p className="text-sm text-ink-2">When evidence is insufficient, leave classification undetermined. Tenant-caused damage requires authorized verification.</p>
        <TextField label="Tenancy code" error={error && ((tenancy.trim() && !PUBLIC_CODE.test(tenancy.trim())) || (classification==='tenant_caused' && !tenancy.trim())) ? 'Enter a valid tenancy code.' : undefined} value={tenancy} onChange={e=>setTenancy(e.target.value)} disabled={mutation.isPending}/>
        <TextField label="Inspection code (optional)" error={error && inspection.trim() && !PUBLIC_CODE.test(inspection.trim()) ? 'Enter a valid inspection code.' : undefined} value={inspection} onChange={e=>setInspection(e.target.value)} disabled={mutation.isPending}/>
        <TextField label="Baseline condition code" error={error && ((baseline.trim() && !PUBLIC_CODE.test(baseline.trim())) || (classification==='existing_damage' && !baseline.trim())) ? 'Enter a valid baseline condition code.' : undefined} value={baseline} onChange={e=>setBaseline(e.target.value)} disabled={mutation.isPending}/>
      </>:action==='repairs'? <>
        <TextArea label="Repair action" error={error && !note.trim() ? 'Enter the repair action.' : undefined} value={note} onChange={e=>setNote(e.target.value)} required disabled={mutation.isPending}/>
        <TextField label="Cost (PHP)" error={error && (parsePesos(cost) === null || (parsePesos(cost) ?? 0) > 999999999999) ? "Enter a valid peso amount." : undefined} inputMode="decimal" value={cost} onChange={e=>setCost(e.target.value)} required disabled={mutation.isPending}/>
        <Select label="Repair progress" value={done} options={[{value:'completed',label:'Completed'},{value:'pending',label:'Pending'}]} onChange={setDone} disabled={mutation.isPending}/>
        {done==='completed'?<TextField label="Completion date and time (Manila)" type="datetime-local" error={error && !Number.isFinite(Date.parse(`${date}:00+08:00`)) ? "Enter a valid completion date and time." : undefined} value={date} onChange={e=>setDate(e.target.value)} required disabled={mutation.isPending}/>:null}
      </>:action==='CLOSED'?<TextArea label={completed?'Resolution note (optional)':'Authorized resolution note'} value={note} onChange={e=>setNote(e.target.value)} error={error && !completed && !note.trim() ? 'Enter an authorized resolution note.' : undefined} required={!completed} disabled={mutation.isPending}/>:<p>Confirm the change to {REPORT_STATUS[action]}.</p>}
      {error?<p role="alert" className="text-danger">{error}</p>:null}
      {mutation.error?<ProblemNotice problem={mutation.error}/>:null}
      <DialogActions><Button onClick={close} disabled={mutation.isPending}>Cancel</Button><Button type="submit" variant="primary" loading={mutation.isPending}>{labels[action]}</Button></DialogActions>
    </Form>
  </DialogContent>;
}
function EvidenceCard({ evidenceRef, reportCode }: { evidenceRef: string; reportCode: string }) {
  const evidence = useEvidence(evidenceRef);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [imgError, setImgError] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const data = evidence.data;

  useEffect(() => {
    if (!data) {
      setObjectUrl(null);
      return;
    }
    setImgError(false);
    const url = URL.createObjectURL(evidenceToBlob(data));
    setObjectUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [data]);

  const alt = `Evidence photo ${evidenceRef} for ${reportCode}`;

  return (
    <div className="flex flex-col gap-10 rounded-control border border-concrete/70 p-12">
      {evidence.isPending ? <Loading label={`Loading evidence ${evidenceRef}`} /> : null}
      {evidence.error ? (
        <div className="flex flex-col gap-8">
          <ProblemNotice problem={evidence.error} />
          <p className="break-all text-xs text-ink-2">{evidenceRef}</p>
        </div>
      ) : null}
      {data && objectUrl ? (
        <>
          {imgError ? (
            <p className="rounded-control border border-concrete/70 bg-plaster p-12 text-sm text-ink-2">
              Preview unavailable; download the image to inspect it.
            </p>
          ) : (
            <img
              src={objectUrl}
              alt={alt}
              onError={() => setImgError(true)}
              className="max-h-[240px] w-full rounded-control border border-concrete/70 bg-plaster object-contain"
            />
          )}
          <p className="break-all text-xs text-ink-2">{evidenceRef}</p>
          <div className="flex flex-wrap items-center gap-12">
            {!imgError ? (
              <Button type="button" variant="secondary" onClick={() => setPreviewOpen(true)}>
                View full size
              </Button>
            ) : null}
            <a href={objectUrl} download={evidenceFilename(evidenceRef, data.mediaType)} className="lt-link text-sm">
              Download
            </a>
          </div>
          <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
            {previewOpen ? (
              <DialogContent title={`Evidence ${evidenceRef}`} description={`Supporting photo for ${reportCode}.`}>
                <div className="flex flex-col gap-12">
                  <img
                    src={objectUrl}
                    alt={alt}
                    className="max-h-[70vh] w-full rounded-control border border-concrete/70 bg-plaster object-contain"
                  />
                  <DialogActions>
                    <a href={objectUrl} download={evidenceFilename(evidenceRef, data.mediaType)} className="lt-link text-sm self-center">
                      Download
                    </a>
                    <Button type="button" variant="secondary" onClick={() => setPreviewOpen(false)}>
                      Close
                    </Button>
                  </DialogActions>
                </div>
              </DialogContent>
            ) : null}
          </Dialog>
        </>
      ) : null}
    </div>
  );
}

export function DamageReportDetailPage(){
  const {reportCode=''}=useParams(); const report=useDamageReport(reportCode); const repairs=useRepairs(reportCode); const [action,setAction]=useState<Action|null>(null);
  const [busy,setBusy]=useState(false);
  const r=report.data; const completed=repairs.data?.some(x=>x.repairedAt!==null)??false;
  return <><PageHeader title="Damage report" crumbs={[{to:'/damage-reports',label:'Damage reports'}]} summary={reportCode}/><QueryState query={report} label="Loading damage report"/>
    {r&&!report.error?<>
      <Panel title="Report details"><p className="font-strong">{REPORT_STATUS[r.status]}</p><p className="break-words">{r.description}</p><p>Classification: {classifications.find(c=>c.value===r.classification)?.label}</p><p>Reported: {formatDayOf(r.reportedAt)}</p><p>Space: <Link className="lt-link" to={`/units/${encodeURIComponent(r.unitCode)}`}>{r.unitCode}</Link> {r.roomCode} {r.spaceCode}</p>{r.resolutionNote?<p>Resolution: {r.resolutionNote}</p>:null}<div className="mt-12 flex flex-wrap gap-8">{r.status==='REPORTED'?<Button variant="primary" onClick={()=>setAction('verify')}>Verify damage</Button>:null}{r.status==='FOR_REPAIR'?<Button variant="primary" onClick={()=>setAction('repairs')}>Record repair</Button>:null}{repairs.data&&!repairs.error?transitionsFor(r.status,completed).map(a=><Button key={a} onClick={()=>setAction(a)}>{labels[a]}</Button>):null}</div></Panel>
      <Panel title="Supporting evidence" className="mt-16">{r.attachmentRefs.length?<div className="grid grid-cols-1 gap-16 md:grid-cols-2">{r.attachmentRefs.map(ref=><EvidenceCard key={ref} evidenceRef={ref} reportCode={r.reportCode}/>)}</div>:<p className="text-sm text-ink-2">No evidence attached.</p>}</Panel>
      <Panel title="Repair history" className="mt-16"><QueryState query={repairs} label="Loading repairs"/>{repairs.data&&!repairs.error?(repairs.data.length?<ul className="divide-y divide-concrete">{repairs.data.map((x,i)=><li key={`${x.createdAt}-${i}`} className="py-12 break-words"><p>{x.action}</p><Money centavos={x.costCentavos}/><p>{x.repairedAt?formatDayOf(x.repairedAt):'Pending'}</p></li>)}</ul>:<p>No repairs recorded.</p>):null}</Panel>
      <Dialog open={action!==null} onOpenChange={v=>{if(!v&&!busy)setAction(null);}}>{action?<ActionForm key={action} report={r} action={action} completed={completed} close={()=>setAction(null)} setBusy={setBusy}/>:null}</Dialog>
    </>:null}</>;
}
