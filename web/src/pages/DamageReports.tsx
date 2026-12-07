import { Link } from 'react-router';
import { useSession } from '../session/session';
import { useRef, useState, type FormEvent } from 'react';
import { useDamageReports, useFileDamageReport, useReportContext, useUploadEvidence } from '../api/damage-reports';
import { newIdempotencyKey } from '../api/client';
import type { Schemas } from '../api/types';
import { Button, Dialog, DialogActions, DialogContent, EmptyState, Form, Panel, ProblemNotice, QueryState, Select, TextArea, TextField, useToasts } from '../components/ui';
import { evidenceFileError, evidencePayload } from '../lib/evidence';
import { REPORT_STATUS } from '../lib/care';
import { filingPayload } from '../lib/damage-reports';
import { formatDayOf } from '../lib/format';
import { PageHeader } from '../shell/PageHeader';

function FilingForm({ context, onClose, setBusy }: { context: Schemas['ReportContext']; onClose(): void; setBusy(value: boolean): void }) {
  const [code, setCode] = useState('');
  const [category, setCategory] = useState('');
  const [asset, setAsset] = useState('none');
  const [description, setDescription] = useState('');
  const [refs, setRefs] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [photoError, setPhotoError] = useState<string>();
  const [uploaded, setUploaded] = useState<string>();
  const [busy, setLocalBusy] = useState(false);
  const uploadAttempt = useRef<{ file: File; key: string } | null>(null);
  const upload = useUploadEvidence();
  const [submitted, setSubmitted] = useState(false);
  const [localError, setLocalError] = useState(false);
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const write = useFileDamageReport();
  const toast = useToasts(s => s.push);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setSubmitted(true);
    const body = filingPayload(context, code.trim().toUpperCase(), category, asset === 'none' ? '' : asset, description, refs.split(/\s+/).filter(Boolean));
    setLocalError(!body);
    if (!body || photoError) return;
    setLocalBusy(true); setBusy(true);
    try {
      let ref = uploaded;
      if (photo && !ref) {
        if (uploadAttempt.current?.file !== photo) uploadAttempt.current = { file: photo, key: newIdempotencyKey() };
        const payload = await evidencePayload(photo, context.propertyCode);
        const result = await upload.mutateAsync({ body: payload, key: uploadAttempt.current.key });
        ref = result.resultId;
        setUploaded(ref);
      }
      if (ref) body.attachmentRefs = [...new Set([...(body.attachmentRefs ?? []), ref])];
      const serialized = JSON.stringify(body);
      if (attempt.current?.body !== serialized) attempt.current = { body: serialized, key: newIdempotencyKey() };
      const result = await write.mutateAsync({ body, key: attempt.current.key });
      toast('Report submitted', result.resultId);
      onClose();
    } catch (error) {
      if (!photoError && !(error instanceof Error && error.name === 'ApiProblem')) setPhotoError('The image could not be read. Choose it again.');
    } finally { setLocalBusy(false); setBusy(false); }
  }
  return <Form onSubmit={submit} noValidate className="flex flex-col gap-12">
    <p className="text-sm text-ink-2">Current stay: {[context.unitCode, context.roomCode, context.spaceCode].filter(Boolean).join(' / ')}</p>
    <TextField label="Report code" value={code} onChange={e => setCode(e.target.value)} hint="Use a unique code with letters, numbers and hyphens." error={submitted && !/^[A-Z][A-Z0-9-]*$/.test(code.trim().toUpperCase()) ? 'Enter a valid report code.' : undefined} disabled={busy} required />
    <Select label="Issue category (required)" value={category} onChange={setCategory} options={context.categoryCodes.map(value => ({value, label:value}))} error={submitted && !category ? 'Choose a category.' : undefined} disabled={busy} fullWidth />
    <Select label="Asset (optional)" value={asset} onChange={setAsset} options={[{value:'none', label:'No asset'}, ...context.assetCodes.map(value => ({value, label:value}))]} disabled={busy} fullWidth />
    <TextArea label="Description" value={description} onChange={e => setDescription(e.target.value)} error={submitted && !description.trim() ? 'Describe the damage.' : undefined} disabled={busy} required />
    <TextArea label="Evidence references (optional)" value={refs} onChange={e => setRefs(e.target.value)} hint="Enter existing private evidence references separated by spaces." error={submitted && refs.split(/\s+/).filter(Boolean).some(ref => !/^EV-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref)) ? "Enter valid evidence references." : undefined} disabled={busy} />
    <TextField label="Photo (optional)" type="file" accept="image/jpeg,image/png,image/webp" disabled={busy || !!uploaded} error={photoError} hint="JPEG, PNG or WebP; less than 192 KiB. The photo uploads privately when you submit." onChange={e => {
      const file = e.target.files?.[0] ?? null;
      setPhoto(file); setPhotoError(file ? evidenceFileError(file, context.propertyCode) : undefined);
      uploadAttempt.current = null; upload.reset();
    }} />
    {uploaded ? <p role="status" className="text-sm text-ink-2 break-words">Photo uploaded. It will be reused if you retry this report. Cancelling now does not delete the uploaded photo.</p> : null}
    {upload.error ? <ProblemNotice problem={upload.error} /> : null}
    {localError ? <p role="alert" className="text-danger text-sm">Check the report code, category, description and evidence references.</p> : null}
    {write.error ? <ProblemNotice problem={write.error} /> : null}
    <DialogActions><Button onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" variant="primary" loading={busy} loadingLabel="Submitting report">Submit report</Button></DialogActions>
  </Form>;
}
function FilingDialog({ onClose, setBusy }: { onClose(): void; setBusy(value: boolean): void }) {
  const context = useReportContext();
  return <DialogContent title="Report damage" description="Report an issue in your current stay.">
    <QueryState query={context} label="Loading your stay" />
    {context.data && !context.error ? <FilingForm context={context.data} onClose={onClose} setBusy={setBusy} /> : <DialogActions><Button onClick={onClose}>Close</Button></DialogActions>}
  </DialogContent>;
}
export function DamageReportsPage() {
  const reports = useDamageReports();
  const tenant = useSession(s => s.me?.user.role === 'tenant');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return <>
    <PageHeader title="Damage reports" summary={tenant ? "Reports you have filed and their current status." : "Damage reports in your properties."} actions={tenant ? <Button variant="primary" onClick={() => setOpen(true)}>Report damage</Button> : undefined} />
    <QueryState query={reports} label="Loading damage reports" />
    {reports.data && !reports.error ? <Panel title={tenant ? "Your reports" : "Reports"}>{reports.data.length === 0 ? <EmptyState title="No damage reports yet" body={tenant ? "Report damage in your current stay when needed." : "No reports in your properties."} /> : <ul className="divide-y divide-concrete">{reports.data.map(report => <li key={report.reportCode} className="py-12 break-words"><p className="font-strong">{tenant ? report.reportCode : <Link className="lt-link" to={`/damage-reports/${encodeURIComponent(report.reportCode)}`}>{report.reportCode}</Link>}</p><p>{report.description}</p><p className="text-sm text-ink-2">{REPORT_STATUS[report.status]} - {formatDayOf(report.reportedAt)}</p></li>)}</ul>}</Panel> : null}
    <Dialog open={tenant && open} onOpenChange={value => { if (!busy) setOpen(value); }}>{open ? <FilingDialog onClose={() => setOpen(false)} setBusy={setBusy} /> : null}</Dialog>
  </>;
}
