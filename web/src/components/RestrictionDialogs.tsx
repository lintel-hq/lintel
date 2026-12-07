import { useRef, useState, type FormEvent } from 'react';
import { newIdempotencyKey } from '../api/client';
import { useDamageReports } from '../api/damage-reports';
import { useSpaceCare } from '../api/restrictions';
import { eligibleReports, restrictionPayload, type SpaceTarget } from '../lib/restrictions';
import { Button, Dialog, DialogContent, DialogActions, Form, Select, TextArea, ProblemNotice, QueryState, useToasts } from './ui';
export type SpaceCareSelection = { space: SpaceTarget; roomCode: string; label: string; kind: 'restrict' | 'clear' };
export function RestrictionDialog({selection,unitCode,close}: {selection:SpaceCareSelection;unitCode:string;close():void}) {
  const {space,roomCode,label,kind}=selection;
  const reports=useDamageReports();
  const mutation=useSpaceCare(kind);
  const toast=useToasts(s=>s.push);
  const [code,setCode]=useState('');
  const [reason,setReason]=useState('');
  const [submitted,setSubmitted]=useState(false);
  const attempt=useRef<{body:string;key:string}|null>(null);
  const eligible=eligibleReports(reports.data??[],unitCode,roomCode,space);
  const title=kind==='restrict'?'Restrict space':'Clear restriction';
  const codeValid=eligible.some(r=>r.reportCode===code);
  function submit(e:FormEvent) {
    e.preventDefault();setSubmitted(true);
    if(mutation.isPending||reports.error||reports.isPending)return;
    const body=restrictionPayload(space,code,reason,eligible);
    if(!body)return;
    const serialized=JSON.stringify(body);
    if(attempt.current?.body!==serialized)attempt.current={body:serialized,key:newIdempotencyKey()};
    mutation.mutate({body,key:attempt.current.key},{onSuccess:()=>{toast(kind==='restrict'?'Space restricted':'Restriction cleared',label);close();}});
  }
  return <Dialog open onOpenChange={open=>{if(!open&&!mutation.isPending)close();}}><DialogContent title={title} description={label}>
    <p className="mb-12 text-sm text-ink-2">{kind==='restrict'?'New assignments to this space will be blocked.':'Choose the report linked to the active restriction. The server requires a completed repair or authorized resolution before clearance.'}</p>
    <QueryState query={reports} label="Loading verified damage reports"/>
    {!reports.isPending&&!reports.error&&!eligible.length?<p className="mb-12 text-sm">No verified damage report matches this space.</p>:null}
    <Form noValidate onSubmit={submit} className="flex flex-col gap-12">
      <Select label="Damage report (required)" value={codeValid?code:''} options={eligible.map(r=>({value:r.reportCode,label:`${r.reportCode}: ${r.description.slice(0,60)}`}))} onChange={setCode} error={submitted&&!codeValid?'Choose a verified report for this space.':undefined} disabled={mutation.isPending||!!reports.error||!eligible.length} fullWidth/>
      <TextArea label="Reason" required value={reason} onChange={e=>setReason(e.target.value)} error={submitted&&!reason.trim()?'Enter a reason.':undefined} disabled={mutation.isPending}/>
      {mutation.error?<ProblemNotice problem={mutation.error}/>:null}
      <DialogActions><Button onClick={close} disabled={mutation.isPending}>Cancel</Button><Button type="submit" variant="primary" loading={mutation.isPending} disabled={reports.isPending||!!reports.error||!eligible.length}>{title}</Button></DialogActions>
    </Form>
  </DialogContent></Dialog>;
}
